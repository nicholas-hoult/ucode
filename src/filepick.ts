// `@` 文件引用: 找出光标处的 @片段、模糊排序、遍历目录、候选选择状态机。纯逻辑(listFiles 读目录),不碰终端。
import fs from 'node:fs';
import path from 'node:path';
import type { Key } from './keys.ts';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', 'coverage', '__pycache__']);
const isSpace = (c: string) => /\s/.test(c);

/** 项目文件清单(相对路径,正斜杠)。广度优先,浅层文件先收;跳过点目录 / 点文件 / 构建产物目录 / 含空白的文件名 */
export function listFiles(root: string, o: { max?: number } = {}): string[] {
  const max = o.max ?? 5000;
  const out: string[] = [];
  const queue: string[] = [''];
  while (queue.length && out.length < max) {
    const rel = queue.shift()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const dirs: string[] = [];
    for (const e of entries) {
      if (e.name.startsWith('.') || /\s/.test(e.name)) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) { out.push(`${p}/`); dirs.push(p); }
      } else if (e.isFile()) out.push(p);
      if (out.length >= max) break;
    }
    queue.push(...dirs);
  }
  return out;
}

export interface AtToken { start: number; end: number; query: string }

/** 光标所在的 @片段: `@` 在行首或空白之后,光标在 `@` 之后、片段之内;end 延伸到片段结尾(采用候选时整段替换) */
export function findAtToken(chars: string[], cursor: number): AtToken | null {
  let s = cursor;
  while (s > 0 && !isSpace(chars[s - 1])) s--;
  if (cursor <= s || chars[s] !== '@') return null;
  let e = cursor;
  while (e < chars.length && !isSpace(chars[e])) e++;
  return { start: s, end: e, query: chars.slice(s + 1, cursor).join('') };
}

const BOUNDARY = new Set(['/', '-', '_', '.']);

function score(p: string, q: string): number | null {
  const lp = p.toLowerCase();
  const depth = (p.match(/\//g) ?? []).length;
  if (q === '') return -(depth * 1000 + p.length);
  const base = p.lastIndexOf('/') + 1;
  let sc = -p.length * 0.5 - depth * 2;
  const idx = lp.indexOf(q);
  if (idx >= 0) {
    sc += 100;
    if (idx === base) sc += 60;
    else if (idx === 0 || BOUNDARY.has(lp[idx - 1])) sc += 30;
    if (idx === 0) sc += 20;
    return sc;
  }
  // 不是连续子串: 逐字符子序列匹配,相邻 / 词边界加分
  let at = 0;
  let prev = -2;
  for (const ch of q) {
    const j = lp.indexOf(ch, at);
    if (j < 0) return null;
    sc += j === prev + 1 ? 5 : 0;
    sc += j === 0 || BOUNDARY.has(lp[j - 1]) ? 8 : 0;
    prev = j;
    at = j + 1;
  }
  return sc;
}

/** 模糊匹配并按相关度排序(同分: 路径短的在前,再按字母序)。空查询: 浅层文件在前 */
export function rankFiles(files: string[], query: string, limit: number): string[] {
  const q = query.toLowerCase();
  const scored: Array<{ p: string; s: number }> = [];
  for (const p of files) {
    const s = score(p, q);
    if (s !== null) scored.push({ p, s });
  }
  scored.sort((a, b) => b.s - a.s || a.p.length - b.p.length || (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  return scored.slice(0, limit).map((x) => x.p);
}

export interface PickerResult {
  consumed: boolean;
  /** 采用候选: 把 [start, end) 替换成 text */
  accept?: { start: number; end: number; text: string };
}

/** 候选选择状态机: refresh 跟随编辑器文本,handle 吞掉 ↑↓ / Tab / Enter / Esc(仅在候选激活时) */
export class AtPicker {
  items: string[] = [];
  sel = 0;
  active = false;
  private tok: AtToken | null = null;
  private lastKey?: string;
  private dismissedKey?: string;
  private files: () => string[];
  private limit: number;
  constructor(files: () => string[], limit = 5) { this.files = files; this.limit = limit; }

  refresh(chars: string[], cursor: number): void {
    const tok = findAtToken(chars, cursor);
    this.tok = tok;
    if (!tok) { this.items = []; this.active = false; this.lastKey = undefined; this.dismissedKey = undefined; return; }
    const key = `${tok.start}:${tok.query}`;
    if (key === this.dismissedKey) { this.active = false; return; }
    if (key !== this.lastKey) {
      this.items = rankFiles(this.files(), tok.query, this.limit);
      this.sel = 0;
      this.lastKey = key;
    }
    this.active = this.items.length > 0;
  }

  handle(key: Pick<Key, 'name' | 'text'>): PickerResult {
    if (!this.active || !this.tok) return { consumed: false };
    switch (key.name) {
      case 'up': this.sel = (this.sel + this.items.length - 1) % this.items.length; return { consumed: true };
      case 'down': this.sel = (this.sel + 1) % this.items.length; return { consumed: true };
      case 'tab':
      case 'enter':
        return { consumed: true, accept: { start: this.tok.start, end: this.tok.end, text: `@${this.items[this.sel]} ` } };
      case 'esc': this.dismissedKey = this.lastKey; this.active = false; return { consumed: true };
      default: return { consumed: false };
    }
  }
}
