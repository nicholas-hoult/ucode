// Ctrl+R「搜索历史提示」面板。纯函数: 过滤、相对时间、画面板。不碰终端。
import { displayWidth } from './markdown.ts';
import type { Style } from './render.ts';
import { truncateWidth } from './richview.ts';
import type { HistoryEntry } from './history.ts';

export function relTime(at: number | undefined, now: number): string {
  if (at === undefined) return '';
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** 子串匹配(忽略大小写)。entries 需最新在前,结果保持这个顺序 */
export function matchHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => e.text.toLowerCase().includes(q));
}

export interface HistPanelInput {
  entries: HistoryEntry[];
  sel: number;
  query: string;
  width: number;
  now: number;
  style: Style;
  /** 列表最多几行 */
  limit?: number;
}

export interface HistPanel {
  rows: string[];
  cursorRow: number;
  cursorCol: number;
  /** 夹到合法范围后的选中下标,调用方写回 */
  sel: number;
  count: number;
}

function firstLine(text: string): string {
  const line = text.split('\n')[0] ?? '';
  return line;
}

function previewLines(text: string, inner: number, max: number): string[] {
  const all = text.split('\n');
  const shown = all.slice(0, max).map((l) => truncateWidth(l, inner));
  if (all.length > max) shown[shown.length - 1] = truncateWidth(`… +${all.length - max} lines`, inner);
  if (shown.length === 0) shown.push('');
  return shown;
}

export function renderHistPanel(i: HistPanelInput): HistPanel {
  const width = Math.max(24, i.width);
  const style = i.style;
  const limit = i.limit ?? 6;
  const matches = matchHistory(i.entries, i.query);
  const sel = matches.length === 0 ? 0 : Math.min(Math.max(0, i.sel), matches.length - 1);
  const start = matches.length <= limit ? 0 : Math.min(Math.max(0, sel - limit + 1), matches.length - limit);
  const window = matches.slice(start, start + limit);

  const side = width >= 76;
  const listW = side ? Math.min(44, Math.floor(width * 0.46)) : width;
  const previewW = side ? width - listW - 1 : width;

  const list: string[] = [];
  if (start > 0) list.push(truncateWidth(`    ↑ ${start} more`, listW));
  if (window.length === 0) list.push(truncateWidth('    (没有匹配的历史)', listW));
  window.forEach((e, n) => {
    const on = start + n === sel && matches.length > 0;
    const age = relTime(e.at, i.now).padEnd(7, ' ');
    const summary = truncateWidth(firstLine(e.text), Math.max(4, listW - 12));
    const line = truncateWidth(`${on ? '  ❯ ' : '    '}${age}${summary}`, listW);
    list.push(on ? style.pick(line) : line);
  });
  const hidden = matches.length - (start + window.length);
  if (hidden > 0) list.push(truncateWidth(`    ↓ ${hidden} more`, listW));

  const selected = matches[sel];
  const inner = Math.max(4, previewW - 4);
  const body = previewLines(selected?.text ?? '', inner, 6);
  const bar = '─'.repeat(inner + 2);
  const preview = [
    style.dim(`╭${bar}╮`),
    ...body.map((l) => `${style.dim('│')} ${l}${' '.repeat(Math.max(0, inner - displayWidth(l)))} ${style.dim('│')}`),
    style.dim(`╰${bar}╯`),
  ];

  const rows: string[] = [style.dim('  Search prompts')];
  if (side) {
    const n = Math.max(list.length, preview.length);
    for (let k = 0; k < n; k++) {
      const left = list[k] ?? '';
      const right = preview[k] ?? '';
      const pad = ' '.repeat(Math.max(0, listW - displayWidth(left)));
      rows.push(left + pad + ' ' + right);
    }
  } else {
    rows.push(...list, ...preview);
  }

  const q = i.query;
  const shownQ = q || 'Filter history…';
  const qInner = Math.max(4, width - 4);
  const qBar = '─'.repeat(qInner + 2);
  const qBody = truncateWidth(`⌕ ${shownQ}`, qInner);
  rows.push(style.dim(`╭${qBar}╮`));
  const filterRow = rows.length;
  rows.push(`${style.dim('│')} ${q ? qBody : style.muted(qBody)}${' '.repeat(Math.max(0, qInner - displayWidth(qBody)))} ${style.dim('│')}`);
  rows.push(style.dim(`╰${qBar}╯`));
  rows.push(style.dim('  ↑/↓ 选择 · Enter 采用 · Esc 取消'));

  const cursorCol = displayWidth('│ ⌕ ') + displayWidth(q);
  return { rows, cursorRow: filterRow, cursorCol, sel, count: matches.length };
}
