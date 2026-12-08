// 输入历史: ~/.config/ucode/history(权限 600)。
// 新写入是一行一个 {"text","at"}(支持多行提示,at 是毫秒时间戳)。仍能读旧的 JSON 字符串行。
// 只存用户输入的提示;含 sk-ant- 的内容一律不写入。
import fs from 'node:fs';
import path from 'node:path';

export const MAX_HISTORY = 1000;

export const isSensitive = (text: string) => /sk-ant-/.test(text);

export interface HistoryEntry { text: string; at?: number }

/** 兼容旧格式(一行一个 JSON 字符串)和新格式({text, at}) */
export function parseHistoryLine(line: string): HistoryEntry | null {
  try {
    const v = JSON.parse(line);
    if (typeof v === 'string') return { text: v };
    if (v && typeof v === 'object' && typeof v.text === 'string') {
      return { text: v.text, at: typeof v.at === 'number' ? v.at : undefined };
    }
  } catch { /* 损坏行 */ }
  return null;
}

export function shouldRecord(text: string, last: string | undefined): boolean {
  if (text.trim() === '') return false;
  if (isSensitive(text)) return false;
  return text !== last;
}

/** 最新在前。旧文件里的纯字符串没有时间 */
export function loadHistoryEntries(file: string): HistoryEntry[] {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out: HistoryEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const e = parseHistoryLine(line);
    if (e) out.push(e);
  }
  return out.reverse();
}

/** 返回最新在前的文本(与 readline 的 history 顺序一致) */
export function loadHistory(file: string): string[] {
  return loadHistoryEntries(file).map((e) => e.text);
}

export function appendHistory(file: string, text: string, max = MAX_HISTORY, at = Date.now()): void {
  try {
    const entries = loadHistoryEntries(file);
    if (!shouldRecord(text, entries[0]?.text)) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = JSON.stringify({ text, at });
    if (entries.length + 1 > max) {
      const keep = [{ text, at }, ...entries].slice(0, max).reverse();
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, keep.map((e) => JSON.stringify({ text: e.text, at: e.at ?? at })).join('\n') + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
    } else {
      fs.appendFileSync(file, row + '\n', { mode: 0o600 });
    }
    fs.chmodSync(file, 0o600);
  } catch { /* 历史写失败不影响使用 */ }
}
