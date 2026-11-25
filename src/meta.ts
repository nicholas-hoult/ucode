// ucode 自有会话元数据: ~/.config/ucode/meta/<sessionId>.json
import fs from 'node:fs';
import path from 'node:path';
import { assertSessionId, metaDir } from './config.ts';

export interface SessionMeta {
  sessionId: string;
  startedAt: string;
  /** ucode = 由 ucode 新建/分叉;external = 续接自其他程序创建的会话 */
  source: 'ucode' | 'external';
  /** SDK 报告的会话累计花费(估算值) */
  totalCostUsd: number;
  /** ucode 上次写完后看到的 JSONL mtime(用于区分「自己写的」与「别人写的」) */
  lastSeenMtimeMs?: number;
  forkedFrom?: string;
}

const metaPath = (id: string) => {
  assertSessionId(id);
  return path.join(metaDir(), `${id}.json`);
};

export function readMeta(id: string): SessionMeta | undefined {
  try {
    return JSON.parse(fs.readFileSync(metaPath(id), 'utf8')) as SessionMeta;
  } catch {
    return undefined;
  }
}

export function writeMeta(meta: SessionMeta): void {
  const p = metaPath(meta.sessionId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
}

export function updateMeta(id: string, init: () => SessionMeta, patch: Partial<SessionMeta>): SessionMeta {
  const cur = readMeta(id) ?? init();
  const next = { ...cur, ...patch };
  writeMeta(next);
  return next;
}
