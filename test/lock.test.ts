import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireLock, checkExternalActivity, lockPath, pidAlive, SessionLockedError, statMtimeProvider,
} from '../src/lock.ts';

let tmp: string;
let oldHome: string | undefined;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-lock-')));
  oldHome = process.env.HOME;
  process.env.HOME = tmp;
});
afterEach(() => {
  process.env.HOME = oldHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 取一个必然已死亡的 pid */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
  return Number(r.stdout.trim());
}

function raceChildren(id: string, n: number, holdMs: number): Promise<string[]> {
  const startAt = Date.now() + 1500;
  const fixture = path.resolve(import.meta.dirname, 'fixtures/lock-child.ts');
  return Promise.all(Array.from({ length: n }, () => new Promise<string>((resolve) => {
    const c = spawn(process.execPath, [fixture, id, String(holdMs)], {
      env: { ...process.env, HOME: tmp, START_AT: String(startAt) },
    });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', () => resolve(out.trim()));
  })));
}

describe('会话锁', () => {
  it('获取与释放,锁文件在 ~/.config/ucode/locks 且不在 ~/.claude', () => {
    const id = randomUUID();
    const l = acquireLock(id);
    expect(l.path).toBe(path.join(tmp, '.config', 'ucode', 'locks', `${id}.lock`));
    const info = JSON.parse(fs.readFileSync(l.path, 'utf8'));
    expect(info.pid).toBe(process.pid);
    expect(typeof info.startedAt).toBe('string');
    expect(fs.existsSync(path.join(tmp, '.claude'))).toBe(false);
    l.release();
    expect(fs.existsSync(l.path)).toBe(false);
    l.release(); // 重复释放安全
  });

  it('同一会话重复获取被拒绝', () => {
    const id = randomUUID();
    const l = acquireLock(id);
    expect(() => acquireLock(id)).toThrow(SessionLockedError);
    l.release();
    acquireLock(id).release();
  });

  it('陈旧锁(pid 不存在)被回收', () => {
    const id = randomUUID();
    fs.mkdirSync(path.dirname(lockPath(id)), { recursive: true });
    const pid = deadPid();
    expect(pidAlive(pid)).toBe(false);
    fs.writeFileSync(lockPath(id), JSON.stringify({ pid, startedAt: new Date().toISOString() }));
    const l = acquireLock(id);
    expect(JSON.parse(fs.readFileSync(l.path, 'utf8')).pid).toBe(process.pid);
    l.release();
  });

  it('损坏且超过 2 秒的锁文件视为陈旧', () => {
    const id = randomUUID();
    fs.mkdirSync(path.dirname(lockPath(id)), { recursive: true });
    fs.writeFileSync(lockPath(id), '{oops');
    const old = new Date(Date.now() - 10_000);
    fs.utimesSync(lockPath(id), old, old);
    acquireLock(id).release();
  });

  it('活着的其他进程持有时被拒绝,release 不会删除别人的锁', () => {
    const id = randomUUID();
    const sleeper = spawn('sleep', ['30']);
    try {
      fs.mkdirSync(path.dirname(lockPath(id)), { recursive: true });
      fs.writeFileSync(lockPath(id), JSON.stringify({ pid: sleeper.pid, startedAt: new Date().toISOString() }));
      expect(() => acquireLock(id)).toThrow(/已被另一个 ucode 进程占用/);
      expect(fs.existsSync(lockPath(id))).toBe(true);
    } finally { sleeper.kill(); }
  });

  it('非法会话 id 被拒绝(防路径穿越)', () => {
    expect(() => acquireLock('../../etc/passwd')).toThrow();
  });

  it('并发抢锁(8 个子进程): 恰好 1 个成功', async () => {
    const id = randomUUID();
    const res = await raceChildren(id, 8, 1500);
    expect(res.filter((r) => r === 'WON')).toHaveLength(1);
    expect(res.filter((r) => r === 'LOCKED')).toHaveLength(7);
    expect(fs.existsSync(lockPath(id))).toBe(false); // 赢家结束后已释放
  });

  it('并发回收陈旧锁(8 个子进程): 恰好 1 个成功', async () => {
    const id = randomUUID();
    fs.mkdirSync(path.dirname(lockPath(id)), { recursive: true });
    fs.writeFileSync(lockPath(id), JSON.stringify({ pid: deadPid(), startedAt: 'x' }));
    const res = await raceChildren(id, 8, 1500);
    expect(res.filter((r) => r === 'WON')).toHaveLength(1);
    expect(res.filter((r) => r === 'LOCKED')).toHaveLength(7);
  });

  it('子进程被杀死后锁变陈旧并可回收', async () => {
    const id = randomUUID();
    const fixture = path.resolve(import.meta.dirname, 'fixtures/lock-child.ts');
    const c = spawn(process.execPath, [fixture, id, '60000'], { env: { ...process.env, HOME: tmp } });
    await new Promise((r) => c.stdout.once('data', r));
    expect(() => acquireLock(id)).toThrow(SessionLockedError);
    c.kill('SIGKILL');
    await new Promise((r) => c.on('close', r));
    acquireLock(id).release(); // 崩溃遗留的锁被识别为陈旧
  });
});

describe('其他程序活跃检测(mtime)', () => {
  const now = 1_000_000_000_000;
  it('窗口内被修改 → 活跃', async () => {
    const r = await checkExternalActivity({ getMtimeMs: () => now - 3000, windowSecs: 15, now });
    expect(r.active).toBe(true);
  });
  it('超过窗口 → 不活跃', async () => {
    expect((await checkExternalActivity({ getMtimeMs: () => now - 20_000, windowSecs: 15, now })).active).toBe(false);
  });
  it('窗口可配置', async () => {
    expect((await checkExternalActivity({ getMtimeMs: () => now - 20_000, windowSecs: 30, now })).active).toBe(true);
    expect((await checkExternalActivity({ getMtimeMs: () => now - 1000, windowSecs: 0, now })).active).toBe(false);
  });
  it('mtime 等于 ucode 自己上次记录的值 → 不算别人写的', async () => {
    const m = now - 2000;
    expect((await checkExternalActivity({ getMtimeMs: () => m, windowSecs: 15, now, ownLastSeenMtimeMs: m })).active).toBe(false);
  });
  it('mtime 比自己记录的更新 → 活跃(有别人写入)', async () => {
    expect((await checkExternalActivity({ getMtimeMs: () => now - 2000, windowSecs: 15, now, ownLastSeenMtimeMs: now - 9000 })).active).toBe(true);
  });
  it('文件不存在 → 不活跃', async () => {
    expect((await checkExternalActivity({ getMtimeMs: () => undefined, windowSecs: 15 })).active).toBe(false);
  });
  it('基于真实文件 mtime 的提供者', async () => {
    const f = path.join(tmp, 'a.jsonl');
    expect((await checkExternalActivity({ getMtimeMs: statMtimeProvider(f), windowSecs: 15 })).active).toBe(false);
    fs.writeFileSync(f, '{}\n');
    expect((await checkExternalActivity({ getMtimeMs: statMtimeProvider(f), windowSecs: 15 })).active).toBe(true);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(f, old, old);
    expect((await checkExternalActivity({ getMtimeMs: statMtimeProvider(f), windowSecs: 15 })).active).toBe(false);
  });
});
