// 对标 Claude Code 终端外观的展示层纯函数: 工具行 / 结果摘要 / diff 预览 / spinner 文案 / 欢迎框。
// 只做字符串变换,不碰 stdout;Renderer(render.ts)在交互 TTY 下调用这些函数。
import { displayWidth } from './markdown.ts';
import { briefInput, formatDuration, truncate } from './render.ts';
import type { Style } from './render.ts';

export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  const k = n / 1000;
  return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`;
}

function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
}

export interface SpinnerInfo { label: string; elapsedMs: number; tokens: number }

/** `思考中… (12s · ↓ 1.5k tokens · esc 中断)` */
export function spinnerLabel(i: SpinnerInfo): string {
  const parts: string[] = [];
  if (i.elapsedMs >= 1000) parts.push(formatElapsed(i.elapsedMs));
  if (i.tokens > 0) parts.push(`↓ ${formatTokens(i.tokens)} tokens`);
  parts.push('esc 中断');
  return `${i.label}… (${parts.join(' · ')})`;
}

export function richToolCall(name: string, input: Record<string, unknown>, style: Style): string {
  return `${style.cyan('⏺')} ${style.bold(name)}${style.dim(`(${briefInput(input)})`)}`;
}

// ---------- 结果摘要 / diff ----------

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const lineArr = (s: string) => (s === '' ? [] : s.split('\n'));

/** 工具结果内容(字符串或内容块数组)→ 文本 */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  }
  return '';
}

/** 旧行红 `-`、新行绿 `+`;超过 max 行折叠 */
export function diffPreview(oldText: string, newText: string, style: Style, max: number): string[] {
  const all = [
    ...lineArr(oldText).map((l) => style.red(`    - ${l}`)),
    ...lineArr(newText).map((l) => style.green(`    + ${l}`)),
  ];
  if (all.length <= max) return all;
  return [...all.slice(0, max), style.dim(`    … 还有 ${all.length - max} 行`)];
}

export interface ToolOutcome {
  name: string;
  input: Record<string, unknown>;
  ok: boolean;
  content: unknown;
  ms: number;
}

function firstLinePlus(text: string): string {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return '';
  const first = truncate(lines[0], 80);
  return lines.length > 1 ? `${first} … +${lines.length - 1} 行` : first;
}

interface EditPair { oldText: string; newText: string }

function editPairs(input: Record<string, unknown>): EditPair[] {
  if (Array.isArray(input.edits)) {
    return input.edits.map((e: any) => ({ oldText: str(e?.old_string), newText: str(e?.new_string) }));
  }
  return [{ oldText: str(input.old_string), newText: str(input.new_string) }];
}

/** `  ⎿  摘要` 以及(Edit/MultiEdit 成功时)后续的 diff 预览行 */
export function richToolResult(o: ToolOutcome, style: Style): string[] {
  const text = contentText(o.content);
  const lead = `  ${style.dim('⎿')}  `;
  const dur = o.ms >= 1000 ? style.dim(` (${formatDuration(o.ms)})`) : '';

  if (!o.ok) return [`${lead}${style.red(firstLinePlus(text) || '执行失败')}${dur}`];

  const file = str(o.input.file_path);
  const nonEmpty = text.split('\n').filter((l) => l.trim() !== '').length;
  switch (o.name) {
    case 'Edit':
    case 'MultiEdit': {
      const pairs = editPairs(o.input);
      const add = pairs.reduce((n, p) => n + lineArr(p.newText).length, 0);
      const del = pairs.reduce((n, p) => n + lineArr(p.oldText).length, 0);
      const diff = pairs.flatMap((p) => diffPreview(p.oldText, p.newText, style, 12)).slice(0, 14);
      return [`${lead}已修改 ${file} (+${add} −${del})${dur}`, ...diff];
    }
    case 'Write':
      return [`${lead}已写入 ${file} (${lineArr(str(o.input.content)).length} 行)${dur}`];
    case 'Read':
      return [`${lead}读取 ${nonEmpty} 行${dur}`];
    case 'Grep':
    case 'Glob':
      return [`${lead}${nonEmpty === 0 ? '没有匹配' : `找到 ${nonEmpty} 行`}${dur}`];
    case 'Bash':
      return [`${lead}${firstLinePlus(text) || '(无输出)'}${dur}`];
    default:
      return [`${lead}${firstLinePlus(text) || '完成'}${dur}`];
  }
}

// ---------- 欢迎框 ----------

export function truncateWidth(s: string, w: number): string {
  if (displayWidth(s) <= w) return s;
  let out = '';
  for (const ch of s) {
    if (displayWidth(out + ch) > w - 1) break;
    out += ch;
  }
  return out + '…';
}

/**
 * 启动头: 三行、无边框。左边是 ucode 自己的小标记,右边是版本、模型、目录。
 * 标记不使用 Claude Code 的图形。
 */
export function welcomeHeader(o: { version: string; detail: string; dir: string; width: number; style: Style }): string[] {
  const art = [' ▄▄▄▄▄  ', ' ██ ██  ', ' ▀▀▀▀▀  '];
  const text = [`ucode ${o.version}`, o.detail, o.dir];
  return art.map((a, n) => {
    const plain = a + text[n];
    if (displayWidth(plain) > o.width) return truncateWidth(plain, o.width);
    return n === 0 ? o.style.dim(a) + o.style.bold(text[n]) : o.style.dim(plain);
  });
}

/** 圆角欢迎框。框宽 = 最长行 + 4,但不超过 width */
export function welcomeBox(lines: string[], width: number, style: Style): string[] {
  const inner = Math.max(4, Math.min(width - 4, Math.max(...lines.map((l) => displayWidth(l)), 0)));
  const bar = '─'.repeat(inner + 2);
  const body = lines.map((l) => {
    const t = truncateWidth(l, inner);
    return `${style.dim('│')} ${t}${' '.repeat(inner - displayWidth(t))} ${style.dim('│')}`;
  });
  return [style.dim(`╭${bar}╮`), ...body, style.dim(`╰${bar}╯`)];
}
