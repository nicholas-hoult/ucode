// 输入层: 多行装配、Ctrl+C/Esc 语义(纯逻辑)+ 交互抽象(管道 / TTY 两种实现)。
import readline from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { completeLine, slashMatches } from './commands.ts';
import { LineEditor } from './editor.ts';
import { AtPicker } from './filepick.ts';
import type { HistoryEntry } from './history.ts';
import { shouldRecord } from './history.ts';
import { matchHistory, renderHistPanel } from './histsearch.ts';
import { renderBox, shortcutLines } from './inputbox.ts';
import { KeyParser } from './keys.ts';
import { displayWidth } from './markdown.ts';
import type { Key } from './keys.ts';
import type { MenuStep } from './permmenu.ts';
import type { Style } from './render.ts';

// ---------- 多行输入 ----------

export type PushResult = { done: false } | { done: true; text: string };

/** 行尾奇数个反斜杠 = 续行;"""  块内原样保留(不解析斜杠命令) */
export class MultilineAssembler {
  private buf: string[] = [];
  private mode: 'none' | 'bs' | 'block' = 'none';
  /** 最近一次完成的输入是否来自 """ 块 */
  lastWasBlock = false;

  get continuing(): boolean { return this.mode !== 'none'; }

  push(line: string): PushResult {
    if (this.mode === 'block') {
      if (line.trim() === '"""') return this.finish(this.buf.join('\n'), true);
      this.buf.push(line);
      return { done: false };
    }
    if (this.mode === 'none') {
      const t = line.trim();
      if (t.startsWith('"""')) {
        const rest = t.slice(3);
        if (rest.length >= 3 && rest.endsWith('"""')) return this.finish(rest.slice(0, -3), true);
        this.mode = 'block';
        if (rest.trim() !== '') this.buf.push(rest);
        return { done: false };
      }
    }
    const trailing = /\\+$/.exec(line)?.[0].length ?? 0;
    if (trailing % 2 === 1) {
      this.buf.push(line.slice(0, -1).trimEnd());
      this.mode = 'bs';
      return { done: false };
    }
    if (this.mode === 'bs') return this.finish([...this.buf, line].join('\n'), false);
    return this.finish(line, false);
  }

  private finish(text: string, block: boolean): PushResult {
    this.buf = [];
    this.mode = 'none';
    this.lastWasBlock = block;
    return { done: true, text };
  }

  /** EOF 时取出未结束的内容 */
  flush(): string | undefined {
    if (this.buf.length === 0) return undefined;
    const t = this.buf.join('\n');
    this.buf = [];
    this.mode = 'none';
    return t;
  }
}

// ---------- 中断语义 ----------

export type CtrlCAction = 'interrupt' | 'exit' | 'clear' | 'hint';

export class InterruptTracker {
  private lastBusy?: number;
  private lastIdle?: number;
  private windowMs: number;
  constructor(windowMs = 2000) { this.windowMs = windowMs; }

  ctrlC(o: { busy: boolean; hasInput?: boolean; now?: number }): CtrlCAction {
    const now = o.now ?? Date.now();
    if (o.busy) {
      if (this.lastBusy !== undefined && now - this.lastBusy <= this.windowMs) { this.lastBusy = undefined; return 'exit'; }
      this.lastBusy = now;
      return 'interrupt';
    }
    if (o.hasInput) { this.lastIdle = undefined; return 'clear'; }
    if (this.lastIdle !== undefined && now - this.lastIdle <= this.windowMs) { this.lastIdle = undefined; return 'exit'; }
    this.lastIdle = now;
    return 'hint';
  }

  esc(o: { busy: boolean }): 'interrupt' | 'none' {
    return o.busy ? 'interrupt' : 'none';
  }
}

// ---------- 交互抽象 ----------

export type InterruptKind = 'esc' | 'ctrlc';

export interface ChoiceOptions {
  render(sel: number): string[];
  reduce(sel: number, key: Key): MenuStep;
}

export interface Interaction {
  /** 读一行(空闲提示符)。null = 输入结束或用户要求退出 */
  readLine(prompt: string): Promise<string | null>;
  /** 读一条主输入。TTY 下是带边框的输入框(返回的文本可含换行);管道下就是一行。null = 结束或退出 */
  readPrompt(o: { continuing: boolean }): Promise<string | null>;
  /** 读一次应答(权限询问)。TTY 为单键;管道为一行。signal 中止时返回 null */
  readKey(prompt: string, signal?: AbortSignal): Promise<string | null>;
  /**
   * 单选菜单(仅交互 TTY 有): render(sel) 给出整块屏幕行,reduce 把按键归约成新选中项 / 最终选择。
   * 返回选择的下标;被取消(Ctrl+C / signal 中止)返回 null。必须在 beginTurn 期间调用。
   */
  readChoice?(o: ChoiceOptions, signal?: AbortSignal): Promise<number | null>;
  /** 读一行说明(拒绝工具时补充原因,仅交互 TTY)。Esc / Ctrl+C / signal 中止返回 null。必须在 beginTurn 期间调用 */
  readText?(label: string, signal?: AbortSignal): Promise<string | null>;
  /** 一轮开始: 监听 Esc/Ctrl+C。返回结束函数 */
  beginTurn(onInterrupt: (k: InterruptKind) => void): () => void;
  close(): void;
}

/** 一轮运行中继续打字: 已回车的各算一条,没回车的草稿在本轮结束时也算一条。Esc 不清它 */
export class PromptQueue {
  private done: string[] = [];
  draft = '';

  addText(s: string) { this.draft += s; }

  backspace() {
    const cs = Array.from(this.draft);
    cs.pop();
    this.draft = cs.join('');
  }

  /** 回车提交当前草稿。空草稿忽略。返回刚提交的文本 */
  commit(): string | null {
    if (this.draft.length === 0) return null;
    this.done.push(this.draft);
    const t = this.draft;
    this.draft = '';
    return t;
  }

  drain(): string[] {
    const out = [...this.done];
    if (this.draft.length > 0) out.push(this.draft);
    this.done = [];
    this.draft = '';
    return out;
  }
}

type Waiter = (l: string | null) => void;

/** 逐行读取 stdin(兼容管道,EOF 返回 null)。read 可通过 signal 取消 */
export function createLineReader(input: NodeJS.ReadableStream) {
  const lines: string[] = [];
  const waiters: Waiter[] = [];
  let buf = '';
  let ended = false;
  input.setEncoding?.('utf8');
  input.on('data', (c: string | Buffer) => {
    buf += c.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      const w = waiters.shift();
      if (w) w(line); else lines.push(line);
    }
  });
  input.on('end', () => {
    ended = true;
    if (buf) { const w = waiters.shift(); if (w) w(buf); else lines.push(buf); buf = ''; }
    while (waiters.length) waiters.shift()!(null);
  });
  return {
    read(prompt: string, out: { write(s: string): unknown }, signal?: AbortSignal): Promise<string | null> {
      out.write(prompt);
      const l = lines.shift();
      if (l !== undefined) return Promise.resolve(l);
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => {
        const w: Waiter = (v) => { signal?.removeEventListener('abort', onAbort); resolve(v); };
        const onAbort = () => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          resolve(null);
        };
        if (signal?.aborted) return resolve(null);
        signal?.addEventListener('abort', onAbort, { once: true });
        waiters.push(w);
      });
    },
    close() { (input as any).pause?.(); },
  };
}

export class PipeInteraction implements Interaction {
  private reader;
  private out: { write(s: string): unknown };
  constructor(input: NodeJS.ReadableStream, out: { write(s: string): unknown }) {
    this.out = out;
    this.reader = createLineReader(input);
  }
  readLine(prompt: string) { return this.reader.read(prompt, this.out); }
  readPrompt(o: { continuing: boolean }) { return this.reader.read(o.continuing ? '… ' : '> ', this.out); }
  readKey(prompt: string, signal?: AbortSignal) { return this.reader.read(prompt, this.out, signal); }
  beginTurn() { return () => {}; }
  close() { this.reader.close(); }
}

export interface TtyOptions {
  stdin: NodeJS.ReadStream;
  out: NodeJS.WriteStream;
  /** 最新在前 */
  history: string[];
  /** 空闲时按 Ctrl+C 的决策(由 InterruptTracker 提供) */
  idleCtrlC(hasInput: boolean): CtrlCAction;
  hintText: string;
  /** 输入框用的样式(颜色可能被关掉) */
  style: Style;
  /** `@` 文件引用的候选来源(相对路径列表);不给就没有 @ 补全 */
  listFiles?: () => string[];
  /** 带时间的历史,Ctrl+R 用。与 history 同步,最新在前 */
  historyEntries?: HistoryEntry[];
  /** 输入区右上方的状态,例如模型名 */
  statusRight?: () => string;
  /** Ctrl+G。返回 null 表示没打开编辑器 */
  editExternally?: (text: string) => string | null;
  /** 运行中的输入被回车收成一条队列时通知(用来在 spinner 旁写一行) */
  onQueued?: (text: string) => void;
}

const DEFAULT_HINT = '? for shortcuts';
const BLOCK_HINT = '多行块: 单独一行 \"\"\" 结束';

export class TtyInteraction implements Interaction {
  private keyWaiter?: (k: string | null) => void;
  private queue = new PromptQueue();
  /** 菜单激活时接管本轮的按键(优先于 keyWaiter 与 Esc 中断) */
  private chooser?: (chunk: string) => void;
  private onInterrupt?: (k: InterruptKind) => void;
  private o: TtyOptions;
  constructor(o: TtyOptions) { this.o = o; }

  /** 把已提交的提示加入内存历史(↑ 回溯、Ctrl+R 用) */
  remember(text: string) {
    if (!shouldRecord(text, this.o.history[0])) return;
    this.o.history.unshift(text);
    this.o.historyEntries?.unshift({ text, at: Date.now() });
  }

  /** 取出本轮排队的提示并清空。没排队则返回空数组 */
  drainQueue(): string[] { return this.queue.drain(); }

  readLine(prompt: string): Promise<string | null> {
    return new Promise((resolve) => {
      const rl = readline.createInterface({
        input: this.o.stdin, output: this.o.out, terminal: true,
        history: [...this.o.history], historySize: 1000, prompt,
        completer: (line: string) => completeLine(line),
      });
      let settled = false;
      const done = (v: string | null) => { if (settled) return; settled = true; rl.close(); resolve(v); };
      rl.on('line', (l) => done(l));
      rl.on('close', () => done(null)); // Ctrl+D
      rl.on('SIGINT', () => {
        const act = this.o.idleCtrlC(rl.line.length > 0);
        if (act === 'exit') { this.o.out.write('\n'); return done(null); }
        if (act === 'clear') { rl.write(null as any, { ctrl: true, name: 'u' }); return; }
        this.o.out.write(`\n${this.o.hintText}\n`);
        rl.prompt();
      });
      rl.prompt();
    });
  }

  /** 上下横线夹着的输入区: raw 模式下自己读键、自己重绘 */
  readPrompt(o: { continuing: boolean }): Promise<string | null> {
    const { stdin, out, style } = this.o;
    return new Promise((resolve) => {
      const ed = new LineEditor({ history: [...this.o.history], complete: completeLine });
      const picker = new AtPicker(() => this.o.listFiles?.() ?? [], 5);
      const parser = new KeyParser();
      const decoder = new StringDecoder('utf8');
      let drawnRows = 0;
      let cursorRow = 0;
      let transient: string | undefined;
      let finished = false;
      let help = false;
      let searching = false;
      let hquery = '';
      let hsel = 0;
      let slashSel = 0;
      let slashKey = '';

      const width = () => Math.max(24, ((out as { columns?: number }).columns || 80) - 1);
      const slashRows = () => slashMatches(ed.text).map((c) => ({ label: '/' + c.name, extra: c.desc }));
      const hint = () => transient ?? (o.continuing ? BLOCK_HINT : DEFAULT_HINT);
      const eraseBox = () => (drawnRows > 0 ? `\r${cursorRow > 0 ? `\u001b[${cursorRow}A` : ''}\u001b[J` : '');
      const paint = (box: { rows: string[]; cursorRow: number; cursorCol: number }) => {
        const up = box.rows.length - 1 - box.cursorRow;
        out.write(`${eraseBox()}${box.rows.join('\n')}${up > 0 ? `\u001b[${up}A` : ''}\r${box.cursorCol > 0 ? `\u001b[${box.cursorCol}C` : ''}`);
        drawnRows = box.rows.length;
        cursorRow = box.cursorRow;
      };
      const draw = () => {
        if (searching) {
          const panel = renderHistPanel({
            entries: this.o.historyEntries ?? this.o.history.map((text) => ({ text })),
            sel: hsel, query: hquery, width: width(), now: Date.now(), style,
          });
          hsel = panel.sel;
          paint(panel);
          return;
        }
        picker.refresh(ed.chars, ed.cursor);
        const commands = picker.active ? [] : slashRows();
        const key = commands.map((c) => c.label).join('\n');
        if (key !== slashKey) { slashKey = key; slashSel = 0; }
        if (slashSel >= commands.length) slashSel = 0;
        const multiline = ed.text.includes('\n');
        paint(renderBox({
          chars: ed.chars, cursor: ed.cursor, width: width(), style, hint: hint(),
          placeholder: ed.chars.length === 0 && !o.continuing ? 'Try "fix lint errors"' : undefined,
          menu: picker.active
            ? { rows: picker.items.map((label) => ({ label })), sel: picker.sel, kind: 'plus' }
            : commands.length ? { rows: commands, sel: slashSel, kind: 'slash' } : undefined,
          aboveNote: multiline ? 'ctrl+g to edit in $EDITOR' : undefined,
          statusRight: !multiline && commands.length === 0 && !picker.active ? this.o.statusRight?.() : undefined,
          shortcuts: help ? shortcutLines() : undefined,
        }));
      };
      const finish = (result: string | null, echo?: string) => {
        finished = true;
        stdin.off('data', onData);
        out.off?.('resize', draw);
        out.write(`${eraseBox()}\u001b[?2004l`);
        if (echo !== undefined && echo.trim() !== '') {
          const lines = echo.split('\n').map((l, i) => (i === 0 ? `${style.pick('❯')} ${l}` : `  ${l}`));
          out.write(lines.join('\n') + '\n');
        }
        resolve(result);
      };
      const onKey = (key: ReturnType<KeyParser['feed']>[number]) => {
        if (key.name === 'ctrl+c') {
          if (searching) { searching = false; return; }
          const act = this.o.idleCtrlC(ed.chars.length > 0);
          if (act === 'exit') return finish(null);
          if (act === 'clear') { ed.clear(); help = false; } else transient = this.o.hintText;
          return;
        }
        if (key.name === 'ctrl+r') { searching = !searching; hquery = ''; hsel = 0; return; }
        if (searching) {
          if (key.name === 'esc') { searching = false; return; }
          if (key.name === 'up') { hsel = Math.max(0, hsel - 1); return; }
          if (key.name === 'down') { hsel += 1; return; }
          if (key.name === 'backspace') { hquery = Array.from(hquery).slice(0, -1).join(''); hsel = 0; return; }
          if (key.name === 'char') { hquery += key.text ?? ''; hsel = 0; return; }
          if (key.name === 'enter') {
            const entries = this.o.historyEntries ?? this.o.history.map((text) => ({ text }));
            const hit = matchHistory(entries, hquery)[hsel];
            if (hit) ed.setText(hit.text);
            searching = false;
            return;
          }
          return;
        }
        if (key.name === 'ctrl+g') {
          stdin.setRawMode?.(false);
          stdin.off('data', onData);
          try {
            const next = this.o.editExternally?.(ed.text);
            if (typeof next === 'string') ed.setText(next);
            else transient = '没有 $VISUAL / $EDITOR,无法打开编辑器';
          } finally {
            stdin.setRawMode?.(true);
            stdin.on('data', onData);
          }
          return;
        }
        transient = undefined;
        if (key.name === 'char' && key.text === '?' && ed.chars.length === 0) { help = !help; return; }
        if (help && key.name === 'esc') { help = false; return; }
        if (help && key.name === 'char') help = false;
        const pick = picker.handle(key);
        if (pick.consumed) {
          if (pick.accept) ed.replaceRange(pick.accept.start, pick.accept.end, pick.accept.text);
          return;
        }
        const commands = slashRows();
        if (commands.length && (key.name === 'up' || key.name === 'down')) {
          const n = commands.length;
          slashSel = key.name === 'down' ? (slashSel + 1) % n : (slashSel + n - 1) % n;
          return;
        }
        if (commands.length && key.name === 'tab') {
          const label = commands[slashSel]?.label;
          if (label) ed.setText(label);
          return;
        }
        if (commands.length && key.name === 'enter' && ed.text !== commands[slashSel]?.label) {
          const label = commands[slashSel]?.label;
          if (label) ed.setText(label);
          return;
        }
        const ev = ed.handle(key);
        if (ev.type === 'submit') finish(ev.text, ed.text);
        else if (ev.type === 'eof') finish(null);
      };
      const onData = (chunk: Buffer | string) => {
        for (const key of parser.feed(typeof chunk === 'string' ? chunk : decoder.write(chunk))) {
          if (finished) return;
          onKey(key);
        }
        if (!finished) draw();
      };

      stdin.setRawMode?.(true);
      stdin.resume();
      out.write('\u001b[?2004h');
      stdin.on('data', onData);
      out.on?.('resize', draw);
      draw();
    });
  }

  readKey(prompt: string, signal?: AbortSignal): Promise<string | null> {
    this.o.out.write(prompt);
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const onAbort = () => { this.keyWaiter = undefined; this.o.out.write('\n'); resolve(null); };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.keyWaiter = (k) => {
        signal?.removeEventListener('abort', onAbort);
        this.keyWaiter = undefined;
        this.o.out.write((k && k >= ' ' ? k : '') + '\n');
        resolve(k);
      };
    });
  }

  readChoice(o: ChoiceOptions, signal?: AbortSignal): Promise<number | null> {
    const { out } = this.o;
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const parser = new KeyParser();
      let sel = 0;
      let rows = 0;
      let settled = false;
      const erase = () => (rows > 0 ? `\r${rows > 1 ? `\u001b[${rows - 1}A` : ''}\u001b[J` : '');
      const draw = () => {
        const r = o.render(sel);
        out.write(erase() + r.join('\n'));
        rows = r.length;
      };
      const done = (v: number | null) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        this.chooser = undefined;
        out.off?.('resize', draw);
        out.write(`${erase()}\u001b[?25h`);
        resolve(v);
      };
      const onAbort = () => done(null);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.chooser = (chunk) => {
        if (chunk.includes('\u0003')) { done(null); this.onInterrupt?.('ctrlc'); return; }
        for (const key of parser.feed(chunk)) {
          const step = o.reduce(sel, key);
          sel = step.sel;
          if (step.pick !== undefined) return done(step.pick);
        }
        draw();
      };
      out.write('\u001b[?25l');
      out.on?.('resize', draw);
      draw();
    });
  }

  readText(label: string, signal?: AbortSignal): Promise<string | null> {
    const { out } = this.o;
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(null);
      const ed = new LineEditor({ history: [], complete: (l) => [[], l] });
      const parser = new KeyParser();
      let settled = false;
      const draw = () => {
        const col = displayWidth(label + ed.chars.slice(0, ed.cursor).join(''));
        out.write(`\r\u001b[2K${label}${ed.text}\r${col > 0 ? `\u001b[${col}C` : ''}`);
      };
      const done = (v: string | null) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        this.chooser = undefined;
        out.write('\r\u001b[2K');
        resolve(v);
      };
      const onAbort = () => done(null);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.chooser = (chunk) => {
        if (chunk.includes('\u0003')) { done(null); this.onInterrupt?.('ctrlc'); return; }
        for (const key of parser.feed(chunk)) {
          if (key.name === 'newline') continue; // 单行输入: 忽略 Alt+Enter / Ctrl+J
          const ev = ed.handle(key.name === 'paste' ? { ...key, text: (key.text ?? '').replace(/\n+/g, ' ') } : key);
          if (ev.type === 'submit') return done(ev.text);
          if (ev.type === 'escape' || ev.type === 'interrupt') return done(null);
        }
        draw();
      };
      draw();
    });
  }

  beginTurn(onInterrupt: (k: InterruptKind) => void): () => void {
    const stdin = this.o.stdin;
    this.onInterrupt = onInterrupt;
    stdin.setRawMode?.(true);
    stdin.resume();
    const parser = new KeyParser();
    const onData = (chunk: Buffer | string) => {
      const s = chunk.toString();
      if (this.chooser) { this.chooser(s); return; }
      if (this.keyWaiter) {
        const w = this.keyWaiter;
        if (s.includes('\u0003')) { w('\u0003'); this.onInterrupt?.('ctrlc'); return; }
        w(s === '\u001b' ? '\u001b' : s[0]);
        return;
      }
      for (const key of parser.feed(s)) {
        if (key.name === 'ctrl+c') this.onInterrupt?.('ctrlc');
        else if (key.name === 'esc') this.onInterrupt?.('esc');
        else if (key.name === 'char' || key.name === 'paste') this.queue.addText(key.text ?? '');
        else if (key.name === 'backspace') this.queue.backspace();
        else if (key.name === 'enter' || key.name === 'newline') {
          const t = this.queue.commit();
          if (t) this.o.onQueued?.(t);
        }
      }
    };
    stdin.on('data', onData);
    return () => {
      // 不在这里关闭 raw 模式: 紧接着 readline 会接管,避免两者之间出现「熟模式」窗口,
      // 此时按 Ctrl+C 会由终端驱动直接发 SIGINT。最终在 close() 里还原。
      stdin.off('data', onData);
      this.keyWaiter = undefined;
      this.chooser = undefined;
      this.onInterrupt = undefined;
    };
  }

  close() { this.o.stdin.setRawMode?.(false); this.o.stdin.pause(); }
}
