// 会话列表。读取一律经 SDK 的 listSessions/getSessionInfo,ucode 自己不解析 JSONL。
import { getSessionInfo, listSessions } from '@anthropic-ai/claude-agent-sdk';
import type { MtimeProvider } from './lock.ts';

export interface SessionRow {
  sessionId: string;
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
    .map((i) => ({ sessionId: i.sessionId, lastModified: i.lastModified, summary: summarize(i.firstPrompt) }))
    .sort((a, b) => b.lastModified - a.lastModified);
}

export function formatSessions(rows: SessionRow[]): string {
  if (rows.length === 0) return '(当前目录没有会话)';
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  return rows.map((r) => `${r.sessionId}  ${fmt(r.lastModified)}  ${r.summary}`).join('\n');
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
