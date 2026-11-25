// 会话列表。读取一律经 SDK 的 listSessions/getSessionInfo,ucode 自己不解析 JSONL。
import { getSessionInfo, listSessions } from '@anthropic-ai/claude-agent-sdk';
import path from 'node:path';
import { isLockedByLiveProcess } from './lock.ts';
import type { MtimeProvider } from './lock.ts';
import { readMeta } from './meta.ts';
import type { Style } from './render.ts';

export interface SessionRow {
  sessionId: string;
  /** 会话记录的工作目录(SDK 提供;可能缺失) */
  cwd?: string;
  lastModified: number;
  summary: string;
}

/** 摘要: 取第一条用户消息前 40 个字符;读不到则降级 */
export function summarize(firstPrompt: string | undefined): string {
  if (!firstPrompt) return '(无法解析)';
  const s = Array.from(firstPrompt.replace(/\s+/g, ' ').trim());
  if (s.length === 0) return '(无法解析)';
  return s.slice(0, 40).join('') + (s.length > 40 ? '…' : '');
}

export async function listCwdSessions(cwd: string): Promise<SessionRow[]> {
  let infos;
  try {
    infos = await listSessions({ dir: cwd, includeWorktrees: false });
  } catch {
    return [];
  }
  return infos
    .map((i) => ({ sessionId: i.sessionId, cwd: i.cwd ?? cwd, lastModified: i.lastModified, summary: summarize(i.firstPrompt) }))
    .sort((a, b) => b.lastModified - a.lastModified);
}

/** 所有项目的会话(SDK 不带 dir 时枚举全部) */
export async function listAllSessions(): Promise<SessionRow[]> {
  let infos;
  try {
    infos = await listSessions({});
  } catch {
    return [];
  }
  return infos
    .map((i) => ({ sessionId: i.sessionId, cwd: i.cwd, lastModified: i.lastModified, summary: summarize(i.firstPrompt) }))
    .sort((a, b) => b.lastModified - a.lastModified);
}

export function relativeTime(ms: number, now: number = Date.now()): string {
  const secs = Math.floor((now - ms) / 1000);
  if (secs < 60) return '刚刚';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (days < 365) return `${months} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
}

export function shortenHome(dir: string, home: string): string {
  if (dir === home) return '~';
  return dir.startsWith(home + path.sep) ? '~' + dir.slice(home.length) : dir;
}

export interface SessionGroup { dir: string | undefined; rows: SessionRow[] }

/** 按项目目录分组: 当前 cwd 的组在最前,其余按最近会话时间倒序;组内倒序 */
export function groupSessions(rows: SessionRow[], cwd: string): SessionGroup[] {
  const map = new Map<string | undefined, SessionRow[]>();
  for (const r of rows) {
    const k = r.cwd;
    (map.get(k) ?? map.set(k, []).get(k)!).push(r);
  }
  const groups: SessionGroup[] = [...map].map(([dir, rs]) => ({ dir, rows: rs.sort((a, b) => b.lastModified - a.lastModified) }));
  const newest = (g: SessionGroup) => g.rows[0].lastModified;
  groups.sort((a, b) => (a.dir === cwd ? -1 : b.dir === cwd ? 1 : newest(b) - newest(a)));
  return groups;
}

export function computeMarks(o: {
  now: number; windowSecs: number; locked: boolean; isCurrent: boolean; lastModified: number; ownLastSeenMtimeMs?: number;
}): string[] {
  if (o.isCurrent) return ['当前'];
  if (o.locked) return ['占用中'];
  const ours = o.ownLastSeenMtimeMs !== undefined && o.lastModified <= o.ownLastSeenMtimeMs + 1;
  if (!ours && (o.now - o.lastModified) / 1000 < o.windowSecs) return ['可能正被其他程序使用'];
  return [];
}

/** 结合锁文件与 ucode 元数据,给某个会话打标记 */
export function marksFor(r: SessionRow, o: { windowSecs: number; currentId?: string; now?: number }): string[] {
  let locked = false;
  try { locked = isLockedByLiveProcess(r.sessionId); } catch { /* 忽略 */ }
  return computeMarks({
    now: o.now ?? Date.now(), windowSecs: o.windowSecs, locked, isCurrent: r.sessionId === o.currentId,
    lastModified: r.lastModified, ownLastSeenMtimeMs: readMeta(r.sessionId)?.lastSeenMtimeMs,
  });
}

export interface FormatGroupedOptions {
  now: number;
  home: string;
  style: Style;
  cwd: string;
  marks?: (r: SessionRow) => string[];
  /** 为每项加连续编号 [n](供 /resume 选择) */
  numbered?: boolean;
}

/** 返回 groups 展开后的扁平行(与 numbered 的编号对应) */
export const flattenGroups = (groups: SessionGroup[]) => groups.flatMap((g) => g.rows);

export function formatGrouped(groups: SessionGroup[], o: FormatGroupedOptions): string {
  if (groups.length === 0) return '(没有会话)';
  let n = 0;
  const blocks = groups.map((g) => {
    const title = g.dir === undefined ? '(未知目录)' : shortenHome(g.dir, o.home);
    const head = o.style.bold(title) + (g.dir === o.cwd ? '  (当前目录)' : '');
    const items = g.rows.map((r) => {
      const idx = o.numbered ? `[${++n}] ` : '';
      const marks = (o.marks?.(r) ?? []).map((m) => o.style.yellow(`[${m}]`)).join(' ');
      return `  ${idx}${r.sessionId}  ${o.style.dim(relativeTime(r.lastModified, o.now))}  ${r.summary}${marks ? '  ' + marks : ''}`;
    });
    return [head, ...items].join('\n');
  });
  return blocks.join('\n\n');
}

/** 通过 SDK 取会话 JSONL 的最后修改时间(毫秒)。用于活跃检测 */
export function sdkMtimeProvider(sessionId: string, cwd: string): MtimeProvider {
  return async () => {
    try {
      return (await getSessionInfo(sessionId, { dir: cwd }))?.lastModified;
    } catch {
      return undefined;
    }
  };
}
