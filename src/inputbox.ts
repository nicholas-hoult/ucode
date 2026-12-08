// 输入区布局: 文本 → 折行后的行 + 光标坐标 → 上下两条通栏横线夹着的屏幕行。纯函数,不碰终端。
// 候选菜单画在横线上方(斜杠命令 / @ 文件),提示与快捷键画在下方。
import { displayWidth } from './markdown.ts';
import type { Style } from './render.ts';
import { truncateWidth } from './richview.ts';

const PROMPT = '❯ ';
const CONT = '  ';

export interface Layout { rows: string[]; cursor: { row: number; col: number } }

/**
 * 把文本按 width(含提示符的内容区宽度)折行。首行带 `❯ `,其余行缩进两格。
 * 光标位置取「光标所在字符放下之前」的位置,所以光标恰好在折行处时停在上一行行尾。
 */
export function layoutText(chars: string[], cursor: number, width: number): Layout {
  const contentW = Math.max(2, width - displayWidth(PROMPT));
  const rows: string[] = [];
  let cur = '';
  let curW = 0;
  let pos = { row: 0, col: displayWidth(PROMPT) };
  const endRow = () => { rows.push((rows.length === 0 ? PROMPT : CONT) + cur); cur = ''; curW = 0; };
  const mark = () => ({ row: rows.length, col: displayWidth(PROMPT) + curW });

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

export interface MenuRow { label: string; extra?: string }

export interface BoxInput {
  chars: string[];
  cursor: number;
  /** 横线宽度(列) */
  width: number;
  style: Style;
  /** 横线下面那一行的提示文字 */
  hint: string;
  /** 内容区最多显示的行数,超出只显示光标附近的窗口 */
  maxRows?: number;
  /** 空内容时画在提示符后面的占位,不改变光标位置 */
  placeholder?: string;
  /** 横线右上方的次要状态,例如模型名。有菜单时不画 */
  statusRight?: string;
  /** 多行时横线右上方的提示(ctrl+g) */
  aboveNote?: string;
  /** 横线上方的菜单。slash: `❯ /cmd` + 描述;plus: `+ 路径` */
  menu?: { rows: MenuRow[]; sel: number; kind: 'slash' | 'plus' };
  /** 取代 hint 的快捷键面板 */
  shortcuts?: string[];
}

export interface Box {
  rows: string[];
  /** 光标在 rows 中的行号与列号(列从 0 起) */
  cursorRow: number;
  cursorCol: number;
}

function padEndWidth(s: string, w: number): string {
  const d = w - displayWidth(s);
  return d > 0 ? s + ' '.repeat(d) : s;
}

function padStartWidth(s: string, w: number): string {
  const d = w - displayWidth(s);
  return d > 0 ? ' '.repeat(d) + s : s;
}

const NAME_COL = 16;

function formatMenuRow(row: MenuRow, sel: boolean, kind: 'slash' | 'plus', width: number): string {
  if (kind === 'plus') return truncateWidth(sel ? `  ❯ + ${row.label}` : `    + ${row.label}`, width);
  const name = padEndWidth(row.label, NAME_COL);
  const body = `${name} ${row.extra ?? ''}`.trimEnd();
  return truncateWidth(sel ? `  ❯ ${body}` : `    ${body}`, width);
}

/** 空输入按 ? 时展开。只列 ucode 实际有的键 */
export function shortcutLines(): string[] {
  return [
    '  ! 执行 shell            Esc 中断当前轮',
    '  / 斜杠命令              Ctrl+C 清空,再按退出',
    '  @ 引用文件              Ctrl+R 搜索历史提示',
    '  \\ 然后回车换行          Ctrl+G 用 $EDITOR 编辑',
    '  回答过程中可以继续打字,这一轮结束后按顺序发送',
  ];
}

export function renderBox(i: BoxInput): Box {
  const { style, width } = i;
  const maxRows = i.maxRows ?? 8;
  const lay = layoutText(i.chars, i.cursor, width);

  let start = 0;
  if (lay.rows.length > maxRows) {
    start = Math.min(Math.max(0, lay.cursor.row - maxRows + 1), lay.rows.length - maxRows);
    if (lay.cursor.row < start) start = lay.cursor.row;
  }
  const visible = lay.rows.slice(start, start + maxRows);

  const above: string[] = [];
  if (i.menu && i.menu.rows.length > 0) {
    for (let n = 0; n < i.menu.rows.length; n++) {
      const line = formatMenuRow(i.menu.rows[n], n === i.menu.sel, i.menu.kind, width);
      above.push(n === i.menu.sel ? style.pick(line) : line);
    }
  } else if (i.aboveNote) {
    above.push(style.muted(padStartWidth(truncateWidth(i.aboveNote, width), width)));
  } else if (i.statusRight) {
    above.push(style.muted(padStartWidth(truncateWidth(i.statusRight, width), width)));
  }

  const paintPrompt = (r: string) => (
    r.startsWith(PROMPT) ? style.pick('❯') + r.slice(1) : r
  );
  const body = visible.map((r, n) => {
    if (n === 0 && i.placeholder && i.chars.length === 0) {
      return style.pick('❯') + ' ' + style.muted(i.placeholder);
    }
    return paintPrompt(r);
  });
  const rule = style.rule('─'.repeat(Math.max(1, width)));
  const below = i.shortcuts?.length
    ? i.shortcuts.map((l) => truncateWidth(l, width))
    : [`  ${style.dim(i.hint)}`];

  return {
    rows: [...above, rule, ...body, rule, ...below],
    cursorRow: above.length + 1 + (lay.cursor.row - start),
    cursorCol: lay.cursor.col,
  };
}
