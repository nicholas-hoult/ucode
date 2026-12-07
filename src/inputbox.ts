// 输入框布局: 文本 → 折行后的行 + 光标坐标 → 带圆角边框的屏幕行。纯函数,不碰终端。
import { displayWidth } from './markdown.ts';
import type { Style } from './render.ts';
import { truncateWidth } from './richview.ts';

const PROMPT = '> ';
const CONT = '  ';

export interface Layout { rows: string[]; cursor: { row: number; col: number } }

/**
 * 把文本按 width(含提示符的内容区宽度)折行。首行带 `> `,其余行缩进两格。
 * 光标位置取「光标所在字符放下之前」的位置,所以光标恰好在折行处时停在上一行行尾。
 */
export function layoutText(chars: string[], cursor: number, width: number): Layout {
  const contentW = Math.max(2, width - PROMPT.length);
  const rows: string[] = [];
  let cur = '';
  let curW = 0;
  let pos = { row: 0, col: PROMPT.length };
  const endRow = () => { rows.push((rows.length === 0 ? PROMPT : CONT) + cur); cur = ''; curW = 0; };
  const mark = () => ({ row: rows.length, col: PROMPT.length + curW });

  for (let i = 0; i < chars.length; i++) {
    if (i === cursor) pos = mark();
    const c = chars[i];
    if (c === '\n') { endRow(); continue; }
    const w = displayWidth(c);
    if (curW + w > contentW) endRow();
    cur += c;
    curW += w;
  }
  if (cursor >= chars.length) pos = mark();
  endRow();
  return { rows, cursor: pos };
}

export interface BoxInput {
  chars: string[];
  cursor: number;
  /** 整个框的宽度(列) */
  width: number;
  style: Style;
  /** 框下面那一行的提示文字 */
  hint: string;
  /** 内容区最多显示的行数,超出只显示光标附近的窗口 */
  maxRows?: number;
  /** 候选列表(@ 文件引用): 有就取代框下面的提示行,选中项带 ❯ */
  list?: { items: string[]; sel: number };
}

export interface Box {
  rows: string[];
  /** 光标在 rows 中的行号与列号(列从 0 起) */
  cursorRow: number;
  cursorCol: number;
}

export function renderBox(i: BoxInput): Box {
  const { style, width } = i;
  const maxRows = i.maxRows ?? 8;
  const inner = Math.max(6, width - 4);
  const lay = layoutText(i.chars, i.cursor, inner);

  let start = 0;
  if (lay.rows.length > maxRows) {
    start = Math.min(Math.max(0, lay.cursor.row - maxRows + 1), lay.rows.length - maxRows);
    if (lay.cursor.row < start) start = lay.cursor.row;
  }
  const visible = lay.rows.slice(start, start + maxRows);

  const bar = '─'.repeat(inner + 2);
  const body = visible.map((r) => {
    const styled = r.startsWith(PROMPT) ? style.bold(style.cyan('>')) + r.slice(1) : r;
    return `${style.dim('│')} ${styled}${' '.repeat(Math.max(0, inner - displayWidth(r)))} ${style.dim('│')}`;
  });
  const below = i.list
    ? i.list.items.map((it, n) => {
        const t = truncateWidth(it, Math.max(4, width - 4));
        return n === i.list!.sel ? `  ${style.bold(style.cyan(`❯ ${t}`))}` : `    ${t}`;
      })
    : [`  ${style.dim(i.hint)}`];
  return {
    rows: [style.dim(`╭${bar}╮`), ...body, style.dim(`╰${bar}╯`), ...below],
    cursorRow: 1 + (lay.cursor.row - start),
    cursorCol: 2 + lay.cursor.col,
  };
}
