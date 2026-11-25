// 会话互斥锁与「其他程序正在使用」检测。
// 锁文件在 ~/.config/ucode/locks/<sessionId>.lock,绝不写入 ~/.claude。
import fs from 'node:fs';
import path from 'node:path';
import { assertSessionId, lockDir } from './config.ts';

export class SessionLockedError extends Error {
  sessionId: string;
  pid: number | undefined;
  constructor(sessionId: string, pid: number | undefined) {
    super(`会话 ${sessionId} 已被另一个 ucode 进程占用${pid ? `(pid ${pid})` : ''},可用 --fork 分叉`);
    this.sessionId = sessionId;
    this.pid = pid;
  }
}
export class SessionActiveElsewhereError extends Error {
  sessionId: string;
  ageSecs: number;
  constructor(sessionId: string, ageSecs: number) {
    super(`该会话正在被其他程序使用(${Math.round(ageSecs)} 秒前刚有写入),可用 --fork 分叉`);
    this.sessionId = sessionId;
    this.ageSecs = ageSecs;
  }
}

export interface LockInfo { pid: number; startedAt: string }
export interface SessionLock { path: string; release(): void }

export const lockPath = (id: string) => {
  assertSessionId(id);
  return path.join(lockDir(), `${id}.lock`);
};

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // 存在但无权限 → 仍然存活
  }
}

function readLock(p: string): { info?: LockInfo; ageMs: number } | undefined {
  try {
    const st = fs.statSync(p);
    let info: LockInfo | undefined;
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (typeof j?.pid === 'number') info = j;
    } catch { /* 内容损坏/尚未写完 */ }
    return { info, ageMs: Date.now() - st.mtimeMs };
  } catch {
    return undefined; // 文件不存在
  }
}

/** 判断已有锁是否陈旧:pid 不存在;内容损坏且超过 2 秒 */
function isStale(r: { info?: LockInfo; ageMs: number }): boolean {
  if (r.info) return !pidAlive(r.info.pid);
  return r.ageMs > 2000;
}

/**
 * 回收陈旧锁。用 mkdir 做一个短暂的回收守卫,避免两个进程同时判定陈旧后
 * 一个把另一个刚建好的新锁删掉。
 */
function reclaimStale(p: string): void {
  const guard = `${p}.reclaim`;
  try {
    fs.mkdirSync(guard);
  } catch {
    try { // 守卫自己也可能陈旧(回收进程崩溃)
      if (Date.now() - fs.statSync(guard).mtimeMs > 5000) fs.rmdirSync(guard);
    } catch { /* ignore */ }
    return;
  }
  try {
    const r = readLock(p);
    if (r && isStale(r)) fs.unlinkSync(p); // 持守卫后重新确认
  } catch { /* ignore */ } finally {
    try { fs.rmdirSync(guard); } catch { /* ignore */ }
  }
}

export function acquireLock(sessionId: string): SessionLock {
  const p = lockPath(sessionId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const body = JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() } satisfies LockInfo);

  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const fd = fs.openSync(p, 'wx', 0o600);
      try { fs.writeSync(fd, body); } finally { fs.closeSync(fd); }
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        process.off('exit', release);
        try { // 只删除属于自己的锁
          const j = JSON.parse(fs.readFileSync(p, 'utf8'));
          if (j.pid === process.pid) fs.unlinkSync(p);
        } catch { /* ignore */ }
      };
      process.on('exit', release);
      return { path: p, release };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const r = readLock(p);
    if (!r) continue; // 刚被释放,重试
    if (isStale(r)) { reclaimStale(p); continue; }
    if (!r.info) { // 别人刚创建、内容还没写完
      sleepSync(20);
      continue;
    }
    throw new SessionLockedError(sessionId, r.info.pid);
  }
  throw new SessionLockedError(sessionId, undefined);
}

function sleepSync(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ---------- 「原版 Claude Code 等其他程序正在写」的活跃检测 ----------

/** 返回会话 JSONL 的 mtime(毫秒);文件不存在返回 undefined */
export type MtimeProvider = () => number | undefined | Promise<number | undefined>;

export function statMtimeProvider(file: string): MtimeProvider {
  return () => {
    try { return fs.statSync(file).mtimeMs; } catch { return undefined; }
  };
}

export interface ActivityCheck {
  active: boolean;
  ageSecs?: number;
}

/**
 * 活跃判定: mtime 在窗口内,且比 ucode 自己上次记录的 mtime 更新
 * (即不是本进程/上一个 ucode 进程写的)。
 * ownLastSeenMtimeMs: ucode 上一次写完后记录的 mtime。
 */
export async function checkExternalActivity(opts: {
  getMtimeMs: MtimeProvider;
  windowSecs: number;
  ownLastSeenMtimeMs?: number;
  now?: number;
}): Promise<ActivityCheck> {
  const mtime = await opts.getMtimeMs();
  if (mtime === undefined) return { active: false };
  const ageSecs = ((opts.now ?? Date.now()) - mtime) / 1000;
  const ours = opts.ownLastSeenMtimeMs !== undefined && mtime <= opts.ownLastSeenMtimeMs + 1;
  if (ours) return { active: false, ageSecs };
  return { active: ageSecs < opts.windowSecs, ageSecs };
}

export async function assertNotActiveElsewhere(sessionId: string, opts: Parameters<typeof checkExternalActivity>[0]): Promise<void> {
  const r = await checkExternalActivity(opts);
  if (r.active) throw new SessionActiveElsewhereError(sessionId, r.ageSecs ?? 0);
}

/** 该会话是否被某个存活进程持有锁(只读检测,不加锁、不回收陈旧锁) */
export function isLockedByLiveProcess(sessionId: string): boolean {
  const r = readLock(lockPath(sessionId));
  return !!r && !isStale(r);
}
