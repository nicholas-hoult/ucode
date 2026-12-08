// 输入框的编辑状态机: 文本、光标、历史、多行、Tab 补全。纯逻辑,不碰终端。
import type { Key } from './keys.ts';

export type EditorEvent =
  | { type: 'submit'; text: string }
  | { type: 'eof' }
  | { type: 'interrupt' }
  | { type: 'escape' }
  | { type: 'none' };

export interface EditorOptions {
  /** 最新在前 */
  history: string[];
  /** 与 readline completer 同形: [候选, 原行] */
  complete(line: string): [string[], string];
}

const NONE: EditorEvent = { type: 'none' };

function commonPrefix(xs: string[]): string {
  let p = xs[0] ?? '';
  for (const x of xs) while (!x.startsWith(p)) p = p.slice(0, -1);
  return p;
}

/** 粘贴文本清理: 统一换行、Tab 变两个空格、去掉其他控制字符 */
function sanitizePaste(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '');
}

export class LineEditor {
  /** 按码点存放,退格 / 光标移动不会拆开中文或 emoji */
  chars: string[] = [];
  cursor = 0;
  /** 最近一次 Tab 给出的候选(下一次任意按键后清空) */
  candidates: string[] = [];
  /** 长粘贴在屏幕上收成占位符,提交时再展开成原文 */
  private pastes: { token: string; text: string }[] = [];
  private pasteN = 0;
  private histIdx = -1;
  private draft = '';
  private o: EditorOptions;

  constructor(o: EditorOptions) { this.o = o; }

  get text(): string { return this.chars.join(''); }

  clear() { this.chars = []; this.cursor = 0; this.histIdx = -1; this.candidates = []; this.pastes = []; }

  /** 整段替换(历史采用、外部编辑器返回)。按码点计,光标放到末尾 */
  setText(text: string) { this.set(text); this.pastes = []; this.candidates = []; this.histIdx = -1; }

  /** 提交给模型 / 写历史用的文本: 把粘贴占位符换回原文 */
  expandedText(): string {
    let t = this.text;
    for (const p of this.pastes) t = t.split(p.token).join(p.text);
    return t;
  }

  /** 把 [start, end) 替换成 text,光标放到新文本之后(@ 候选采用) */
  replaceRange(start: number, end: number, text: string) {
    const cs = Array.from(text);
    this.chars.splice(start, end - start, ...cs);
    this.cursor = start + cs.length;
    this.candidates = [];
  }

  private set(text: string) { this.chars = Array.from(text); this.cursor = this.chars.length; this.pastes = []; }

  /** 短粘贴原样进入编辑区;达到 4 行或 500 字时收成 `[Pasted text #N +M lines]`,提交时展开 */
  private insertPaste(s: string) {
    const lines = s === '' ? 0 : s.split('\n').length;
    if (lines < 4 && s.length <= 500) { this.insert(s); return; }
    const token = `[Pasted text #${++this.pasteN} +${lines} lines]`;
    this.pastes.push({ token, text: s });
    this.insert(token);
  }

  private insert(s: string) {
    const cs = Array.from(s);
    this.chars.splice(this.cursor, 0, ...cs);
    this.cursor += cs.length;
  }

  private lineStart(i: number): number {
    let j = i;
    while (j > 0 && this.chars[j - 1] !== '\n') j--;
    return j;
  }

  private lineEnd(i: number): number {
    let j = i;
    while (j < this.chars.length && this.chars[j] !== '\n') j++;
    return j;
  }

  private wordLeft(): number {
    let j = this.cursor;
    while (j > 0 && /\s/.test(this.chars[j - 1])) j--;
    while (j > 0 && !/\s/.test(this.chars[j - 1])) j--;
    return j;
  }

  private wordRight(): number {
    let j = this.cursor;
    while (j < this.chars.length && /\s/.test(this.chars[j])) j++;
    while (j < this.chars.length && !/\s/.test(this.chars[j])) j++;
    return j;
  }

  private historyPrev() {
    if (this.histIdx >= this.o.history.length - 1) return;
    if (this.histIdx === -1) this.draft = this.text;
    this.histIdx++;
    this.set(this.o.history[this.histIdx]);
  }

  private historyNext() {
    if (this.histIdx < 0) return;
    this.histIdx--;
    this.set(this.histIdx === -1 ? this.draft : this.o.history[this.histIdx]);
  }

  handle(key: Key): EditorEvent {
    if (key.name !== 'tab') this.candidates = [];
    switch (key.name) {
      case 'char': this.insert(key.text ?? ''); return NONE;
      case 'paste': this.insertPaste(sanitizePaste(key.text ?? '')); return NONE;
      case 'newline': this.insert('\n'); return NONE;
      case 'enter': {
        let n = 0;
        for (let j = this.cursor - 1; j >= 0 && this.chars[j] === '\\'; j--) n++;
        if (n % 2 === 1) { this.chars[this.cursor - 1] = '\n'; return NONE; } // 行尾 `\` + Enter = 换行
        return { type: 'submit', text: this.expandedText() };
      }
      case 'backspace':
        if (this.cursor > 0) this.chars.splice(--this.cursor, 1);
        return NONE;
      case 'delete':
        if (this.cursor < this.chars.length) this.chars.splice(this.cursor, 1);
        return NONE;
      case 'left': case 'ctrl+b': this.cursor = Math.max(0, this.cursor - 1); return NONE;
      case 'right': case 'ctrl+f': this.cursor = Math.min(this.chars.length, this.cursor + 1); return NONE;
      case 'home': case 'ctrl+a': this.cursor = this.lineStart(this.cursor); return NONE;
      case 'end': case 'ctrl+e': this.cursor = this.lineEnd(this.cursor); return NONE;
      case 'alt+b': this.cursor = this.wordLeft(); return NONE;
      case 'alt+f': this.cursor = this.wordRight(); return NONE;
      case 'ctrl+w': case 'alt+backspace': {
        const j = this.wordLeft();
        this.chars.splice(j, this.cursor - j);
        this.cursor = j;
        return NONE;
      }
      case 'ctrl+k': {
        const end = this.lineEnd(this.cursor);
        this.chars.splice(this.cursor, (end === this.cursor && end < this.chars.length ? 1 : end - this.cursor));
        return NONE;
      }
      case 'ctrl+u': {
        const start = this.lineStart(this.cursor);
        this.chars.splice(start, this.cursor - start);
        this.cursor = start;
        return NONE;
      }
      case 'up': {
        const start = this.lineStart(this.cursor);
        if (start === 0) { this.historyPrev(); return NONE; }
        const col = this.cursor - start;
        const prevStart = this.lineStart(start - 1);
        this.cursor = prevStart + Math.min(col, start - 1 - prevStart);
        return NONE;
      }
      case 'down': {
        const end = this.lineEnd(this.cursor);
        if (end >= this.chars.length) { this.historyNext(); return NONE; }
        const col = this.cursor - this.lineStart(this.cursor);
        const nextStart = end + 1;
        this.cursor = nextStart + Math.min(col, this.lineEnd(nextStart) - nextStart);
        return NONE;
      }
      case 'tab': {
        const t = this.text;
        if (t.includes('\n') || this.cursor !== this.chars.length) return NONE;
        const [hits] = this.o.complete(t);
        if (hits.length === 1) this.set(hits[0]);
        else if (hits.length > 1) { this.set(commonPrefix(hits)); this.candidates = hits; }
        return NONE;
      }
      case 'ctrl+d':
        if (this.chars.length === 0) return { type: 'eof' };
        if (this.cursor < this.chars.length) this.chars.splice(this.cursor, 1);
        return NONE;
      case 'ctrl+c': return { type: 'interrupt' };
      case 'esc': return { type: 'escape' };
      default: return NONE;
    }
  }
}
