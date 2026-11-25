// 输入历史: ~/.config/ucode/history(权限 600)。每行一个 JSON 字符串(支持多行提示)。
// 只存用户输入的提示;含 sk-ant- 的内容一律不写入。
import fs from 'node:fs';
import path from 'node:path';

export const MAX_HISTORY = 1000;

export const isSensitive = (text: string) => /sk-ant-/.test(text);

export function shouldRecord(text: string, last: string | undefined): boolean {
  if (text.trim() === '') return false;
  if (isSensitive(text)) return false;
  return text !== last;
}

/** 返回最新在前的数组(与 readline 的 history 顺序一致) */
export function loadHistory(file: string): string[] {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out: string[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const v = JSON.parse(line);
      if (typeof v === 'string') out.push(v);
    } catch { /* 忽略损坏行 */ }
  }
  return out.reverse();
}

export function appendHistory(file: string, text: string, max = MAX_HISTORY): void {
  try {
    const entries = loadHistory(file);
    if (!shouldRecord(text, entries[0])) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (entries.length + 1 > max) {
      const keep = [text, ...entries].slice(0, max).reverse();
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, keep.map((e) => JSON.stringify(e)).join('\n') + '\n', { mode: 0o600 });
      fs.renameSync(tmp, file);
    } else {
      fs.appendFileSync(file, JSON.stringify(text) + '\n', { mode: 0o600 });
    }
    fs.chmodSync(file, 0o600);
  } catch { /* 历史写失败不影响使用 */ }
}
