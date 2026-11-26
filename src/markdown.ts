// 终端 Markdown 渲染: 显示宽度、带样式的折行、行内样式、按行流式的块级渲染。
// 全部是纯函数 / 纯状态机,不碰 stdout,方便单测。样式开关来自 Style(关闭时只剩纯文本)。
import type { Style } from './render.ts';

// eslint-disable-next-line no-control-regex
const ANSI_SPLIT = /(\u001b\[[0-9;?]*[A-Za-z])/;

// ---------- 显示宽度 ----------

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function isZeroWidth(cp: number): boolean {
  return (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f);
}

function charWidth(cp: number): number {
  if (isZeroWidth(cp)) return 0;
  return isWide(cp) ? 2 : 1;
}

/** 终端里占的列数: 中日韩全角 2,组合字符与 ANSI 序列 0 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const part of s.split(ANSI_SPLIT)) {
    if (part.startsWith('\u001b[')) continue;
    for (const ch of part) w += charWidth(ch.codePointAt(0)!);
  }
  return w;
}

// ---------- 带样式的折行 ----------

interface Atom { text: string; w: number; ansi: boolean }
interface Unit { atoms: Atom[]; w: number; spaceBefore: boolean }

function toAtoms(s: string): Atom[] {
  const atoms: Atom[] = [];
  for (const part of s.split(ANSI_SPLIT)) {
    if (part === '') continue;
    if (part.startsWith('\u001b[')) { atoms.push({ text: part, w: 0, ansi: true }); continue; }
    for (const ch of part) atoms.push({ text: ch, w: charWidth(ch.codePointAt(0)!), ansi: false });
  }
  return atoms;
}

/** 折行单元: 空格分隔的词;全角字符各自成单元(可在任意两字之间折行) */
function toUnits(atoms: Atom[]): Unit[] {
  const units: Unit[] = [];
  let cur: Unit | undefined;
  let space = false;
  const flush = () => { if (cur) { units.push(cur); cur = undefined; } };
  for (const a of atoms) {
    if (a.ansi) {
      if (!cur) { cur = { atoms: [], w: 0, spaceBefore: space }; space = false; }
      cur.atoms.push(a);
      continue;
    }
    if (a.text === ' ') { flush(); space = true; continue; }
    if (a.w === 2) {
      // 全角字符自成单元;前面若是只含 ANSI 的单元,并进来以免样式码被拆开
      const pre = cur && cur.w === 0 ? cur : undefined;
      if (!pre) flush();
      const u: Unit = pre ?? { atoms: [], w: 0, spaceBefore: space };
      if (!pre) space = false;
      u.atoms.push(a); u.w += 2;
      units.push(u); cur = undefined;
      continue;
    }
    if (!cur) { cur = { atoms: [], w: 0, spaceBefore: space }; space = false; }
    cur.atoms.push(a); cur.w += a.w;
  }
  flush();
  return units;
}

interface Open { code: number; seq: string }

function trackAnsi(active: Open[], seq: string): void {
  const m = /^\u001b\[(\d+)m$/.exec(seq);
  if (!m) return;
  const code = Number(m[1]);
  const drop = (pred: (c: number) => boolean) => { for (let i = active.length - 1; i >= 0; i--) if (pred(active[i].code)) active.splice(i, 1); };
  if (code === 0) active.length = 0;
  else if (code === 22) drop((c) => c === 1 || c === 2);
  else if (code === 23) drop((c) => c === 3);
  else if (code === 24) drop((c) => c === 4);
  else if (code === 39) drop((c) => c >= 30 && c <= 37);
  else active.push({ code, seq });
}

/**
 * 按显示宽度折行。first / rest 是首行 / 续行的前缀(可含 ANSI,不参与样式延续)。
 * 折行时若有未关闭的样式: 行尾补 reset,下一行在前缀之后重新打开。
 */
export function wrapAnsi(s: string, width: number, first: string, rest: string): string[] {
  const units = toUnits(toAtoms(s));
  const lines: string[] = [];
  const active: Open[] = [];
  let line = first;
  let lineW = displayWidth(first);
  let hasContent = false;

  const newLine = () => {
    if (active.length) line += '\u001b[0m';
    lines.push(line);
    line = rest + active.map((o) => o.seq).join('');
    lineW = displayWidth(rest);
    hasContent = false;
  };
  const put = (a: Atom) => {
    line += a.text; lineW += a.w;
    if (a.ansi) trackAnsi(active, a.text); else hasContent = true;
  };

  for (const u of units) {
    const gap = hasContent && u.spaceBefore ? 1 : 0;
    if (hasContent && lineW + gap + u.w > width) newLine();
    else if (gap) { line += ' '; lineW += 1; }
    if (lineW + u.w > width && u.w > 0) {
      // 单词比一整行还长: 逐字符强制断开
      for (const a of u.atoms) {
        if (!a.ansi && hasContent && lineW + a.w > width) newLine();
        put(a);
      }
    } else {
      for (const a of u.atoms) put(a);
    }
  }
  if (hasContent || lines.length === 0 || line !== rest) lines.push(line);
  return lines;
}

// ---------- 行内样式 ----------

const PH_OPEN = '';
const PH_CLOSE = '';

export function renderInline(text: string, style: Style): string {
  const holes: string[] = [];
  const hold = (s: string) => { holes.push(s); return `${PH_OPEN}${holes.length - 1}${PH_CLOSE}`; };
  let t = text.replace(/`([^`\n]+)`/g, (_, c: string) => hold(style.cyan(c)));
  t = t.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) => hold(style.underline(label) + style.dim(` (${url})`)));
  t = t.replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, (_, c: string) => style.bold(c));
  t = t.replace(/(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g, (_, c: string) => style.italic(c));
  t = t.replace(/(?<!\w)_(?!\s)([^_\n]+?)(?<!\s)_(?!\w)/g, (_, c: string) => style.italic(c));
  return t.replace(new RegExp(`${PH_OPEN}(\\d+)${PH_CLOSE}`, 'g'), (_, i: string) => holes[Number(i)]);
}

// ---------- 块级流式渲染 ----------

export interface MarkdownOptions {
  style: Style;
  /** 可用宽度(列数) */
  width: () => number;
  /** 整段输出第一行的前缀(如 `⏺ `),之后的行用 indent */
  first: string;
  indent: string;
}

const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE_RE = /^>\s?(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

/** 按行喂入文本,吐出渲染好的行(不含换行符)。不完整的行先攒着 */
export class MarkdownStream {
  private buf = '';
  private inFence = false;
  private started = false;
  private lastBlank = false;
  private o: MarkdownOptions;
  constructor(o: MarkdownOptions) { this.o = o; }

  push(text: string): string[] {
    this.buf += text;
    const out: string[] = [];
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      out.push(...this.renderLine(line));
    }
    return out;
  }

  flush(): string[] {
    if (this.buf === '') return [];
    const line = this.buf;
    this.buf = '';
    return this.renderLine(line);
  }

  /** 是否还有没吐出的半行 */
  get pending(): boolean { return this.buf !== ''; }

  /** 半行的实时预览: 按当前内容渲染,但不改变流状态(围栏、空行折叠、首行标记) */
  preview(): string[] {
    if (this.buf === '') return [];
    const saved = { inFence: this.inFence, started: this.started, lastBlank: this.lastBlank };
    const lines = this.renderLine(this.buf);
    Object.assign(this, saved);
    return lines;
  }

  private prefix(): string { return this.started ? this.o.indent : this.o.first; }

  private emit(lines: string[]): string[] {
    if (lines.length) { this.started = true; this.lastBlank = false; }
    return lines;
  }

  private renderLine(line: string): string[] {
    const { style } = this.o;
    const width = Math.max(4, this.o.width());

    if (FENCE_RE.test(line)) { this.inFence = !this.inFence; return []; }
    if (this.inFence) return this.emit([`${this.prefix()}  ${line}`]);

    if (line.trim() === '') {
      if (!this.started || this.lastBlank) return [];
      this.lastBlank = true;
      return [''];
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const plainBold: Style = { ...style, bold: (s) => s };
      const text = renderInline(heading[2], plainBold);
      const styled = heading[1].length === 1 ? style.bold(style.underline(text)) : style.bold(text);
      return this.emit(wrapAnsi(styled, width, this.prefix(), this.o.indent));
    }

    if (HR_RE.test(line)) {
      const p = this.prefix();
      return this.emit([p + style.dim('─'.repeat(Math.max(3, Math.min(40, width - displayWidth(p)))))]);
    }

    const quote = QUOTE_RE.exec(line);
    if (quote) {
      const mark = style.dim('▎ ');
      return this.emit(wrapAnsi(renderInline(quote[1], style), width, this.prefix() + mark, this.o.indent + mark));
    }

    const list = LIST_RE.exec(line);
    if (list) {
      const marker = /^\d/.test(list[2]) ? list[2] : '•';
      const head = `${list[1]}${marker} `;
      return this.emit(wrapAnsi(renderInline(list[3], style), width, this.prefix() + head, this.o.indent + ' '.repeat(displayWidth(head))));
    }

    return this.emit(wrapAnsi(renderInline(line, style), width, this.prefix(), this.o.indent));
  }
}
