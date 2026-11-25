// ucode 命令行入口
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { forkSession } from '@anthropic-ai/claude-agent-sdk';
import { baseUrl, deleteKey, login, resolveKey, whoami } from './auth.ts';
import { activeWindowSecs, assertSessionId } from './config.ts';
import { Renderer, runTurn } from './engine.ts';
import { describeError } from './errors.ts';
import { acquireLock, assertNotActiveElsewhere, SessionActiveElsewhereError, SessionLockedError } from './lock.ts';
import { readMeta, updateMeta } from './meta.ts';
import { TerminalPermissionPolicy } from './permission.ts';
import type { PermissionPolicy } from './permission.ts';
import { formatSessions, listCwdSessions, sdkMtimeProvider } from './sessions.ts';

export const VERSION = '0.0.1';

const HELP = `ucode ${VERSION} — 基于 Claude Agent SDK 构建的命令行工具(BYOK,仅使用 API key)

用法:
  ucode                      进入交互模式
  ucode -p "提示"             非交互一次性运行
  ucode sessions             列出当前目录的会话
  ucode login | logout | whoami
选项:
  -r, --resume <id>          续接会话
      --continue             续接当前目录最近的会话
      --fork <id>            分叉会话后在新会话中继续
      --config-dir <dir>     覆盖 CLAUDE_CONFIG_DIR(默认 ~/.claude)
      --allow-tools <a,b>    非交互模式放行的工具白名单
      --active-window <秒>   判定「其他程序正在使用」的窗口(默认 15)
      --model <name>         指定模型
  -h, --help / -v, --version
`;

export interface CliIO {
  stdout: { write(s: string): unknown };
  stderr: { write(s: string): unknown };
  stdin: NodeJS.ReadableStream;
  /** 测试注入: 覆盖权限策略 */
  policy?: PermissionPolicy;
}

/** 逐行读取 stdin(兼容 TTY 与管道,EOF 返回 null) */
export function createLineReader(input: NodeJS.ReadableStream) {
  const lines: string[] = [];
  const waiters: Array<(l: string | null) => void> = [];
  let buf = '';
  let ended = false;
  input.setEncoding?.('utf8');
  input.on('data', (c: string | Buffer) => {
    buf += c.toString();
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      const w = waiters.shift();
      if (w) w(line); else lines.push(line);
    }
  });
  input.on('end', () => {
    ended = true;
    if (buf) { const w = waiters.shift(); if (w) w(buf); else lines.push(buf); buf = ''; }
    while (waiters.length) waiters.shift()!(null);
  });
  return {
    read(prompt: string, out: { write(s: string): unknown }): Promise<string | null> {
      out.write(prompt);
      const l = lines.shift();
      if (l !== undefined) return Promise.resolve(l);
      if (ended) return Promise.resolve(null);
      return new Promise((r) => waiters.push(r));
    },
    close() { (input as any).pause?.(); },
  };
}

export async function main(argv: string[], io?: Partial<CliIO>): Promise<number> {
  const stdout = io?.stdout ?? process.stdout;
  const stderr = io?.stderr ?? process.stderr;
  const stdin = io?.stdin ?? process.stdin;

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        print: { type: 'string', short: 'p' },
        resume: { type: 'string', short: 'r' },
        continue: { type: 'boolean' },
        fork: { type: 'string' },
        'config-dir': { type: 'string' },
        'allow-tools': { type: 'string' },
        'active-window': { type: 'string' },
        model: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    stderr.write(`参数错误: ${(e as Error).message}\n\n${HELP}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.help) { stdout.write(HELP); return 0; }
  if (v.version) { stdout.write(`ucode ${VERSION}\n`); return 0; }

  if (v['config-dir']) process.env.CLAUDE_CONFIG_DIR = v['config-dir'];
  const cwd = process.cwd();
  const cmd = positionals[0];

  try {
    if (cmd === 'login') return await login();
    if (cmd === 'logout') {
      stderr.write(deleteKey() ? '已退出登录,key 已删除\n' : '没有已保存的 key\n');
      return 0;
    }
    if (cmd === 'whoami') { stdout.write(whoami() + '\n'); return 0; }
    if (cmd === 'sessions') { stdout.write(formatSessions(await listCwdSessions(cwd)) + '\n'); return 0; }
    if (cmd) { stderr.write(`未知命令: ${cmd}\n\n${HELP}`); return 2; }
  } catch (e) {
    stderr.write(`错误: ${describeError(e)}\n`);
    return 1;
  }

  // ---- 对话模式 ----
  const resolved = resolveKey();
  if (!resolved) { stderr.write('尚未登录: 请运行 ucode login,或设置环境变量 ANTHROPIC_API_KEY\n'); return 1; }

  const windowSecs = activeWindowSecs(v['active-window']);
  const modes = [v.resume, v.continue, v.fork].filter((x) => x !== undefined && x !== false).length;
  if (modes > 1) { stderr.write('--resume / --continue / --fork 只能选一个\n'); return 2; }

  // 1) 决定会话 id
  let sessionId: string;
  let isNew = true;
  let forkedFrom: string | undefined;
  let forkMtime: number | undefined;
  try {
    if (v.fork) {
      assertSessionId(v.fork);
      const r = await forkSession(v.fork, { dir: cwd });
      sessionId = r.sessionId;
      forkedFrom = v.fork;
      forkMtime = await sdkMtimeProvider(sessionId, cwd)(); // 刚由本进程(经 SDK)写出,不算「他人写入」
      isNew = false; // fork 后的会话已有内容,用 resume 续接
      stderr.write(`已从 ${v.fork} 分叉出新会话 ${sessionId}\n`);
    } else if (v.resume) {
      assertSessionId(v.resume);
      sessionId = v.resume;
      isNew = false;
    } else if (v.continue) {
      const rows = await listCwdSessions(cwd);
      if (rows.length === 0) { stderr.write('当前目录没有可续接的会话\n'); return 1; }
      sessionId = rows[0].sessionId;
      isNew = false;
    } else {
      sessionId = randomUUID();
    }
  } catch (e) {
    stderr.write(`错误: ${describeError(e)}\n`);
    return 1;
  }

  // 2) 加锁 + 活跃检测
  let lock;
  try {
    lock = acquireLock(sessionId);
  } catch (e) {
    if (e instanceof SessionLockedError) { stderr.write(`${e.message}\n`); return 3; }
    throw e;
  }
  const getMtime = sdkMtimeProvider(sessionId, cwd);
  const startMeta = readMeta(sessionId);
  let lastSeen = forkMtime ?? startMeta?.lastSeenMtimeMs;
  if (!isNew) {
    try {
      await assertNotActiveElsewhere(sessionId, { getMtimeMs: getMtime, windowSecs, ownLastSeenMtimeMs: lastSeen });
    } catch (e) {
      lock.release();
      if (e instanceof SessionActiveElsewhereError) { stderr.write(`${e.message}\n`); return 3; }
      throw e;
    }
  }

  // 3) 运行
  const reader = createLineReader(stdin);
  const interactive = v.print === undefined;
  const policy: PermissionPolicy = io?.policy ?? new TerminalPermissionPolicy({
    interactive,
    ask: (p) => reader.read(p, stderr),
    allowTools: v['allow-tools']?.split(',').map((s) => s.trim()).filter(Boolean),
  });
  const renderer = new Renderer(stdout, stderr);
  const abort = { current: undefined as AbortController | undefined };
  const onSigint = () => {
    if (abort.current) abort.current.abort();
    else { lock.release(); process.exit(130); }
  };
  process.on('SIGINT', onSigint);

  let exitCode = 0;
  const initMeta = () => ({ sessionId, startedAt: new Date().toISOString(), source: (isNew || forkedFrom ? 'ucode' : 'external') as 'ucode' | 'external', totalCostUsd: 0, forkedFrom });
  let prevTotal = readMeta(sessionId)?.totalCostUsd;
  if (isNew) prevTotal = 0;
  let nextIsNew = isNew;

  const turn = async (prompt: string): Promise<boolean> => {
    // 每轮之前复查: 如果期间被其他程序写入则中止
    if (!nextIsNew) {
      try {
        await assertNotActiveElsewhere(sessionId, { getMtimeMs: getMtime, windowSecs, ownLastSeenMtimeMs: lastSeen });
      } catch (e) {
        if (e instanceof SessionActiveElsewhereError) { stderr.write(`${e.message}\n`); exitCode = 3; return false; }
        throw e;
      }
    }
    abort.current = new AbortController();
    const r = await runTurn({
      prompt, sessionId, isNew: nextIsNew, cwd, apiKey: resolved.key, baseUrl: process.env.ANTHROPIC_BASE_URL ? baseUrl() : undefined,
      configDir: v['config-dir'], policy, renderer, abort: abort.current, model: v.model,
    });
    abort.current = undefined;
    nextIsNew = false;
    // 记录本进程写完后的 mtime 与花费(元数据只写 ucode 自己的目录)
    lastSeen = await getMtime();
    const patch: Record<string, unknown> = { lastSeenMtimeMs: lastSeen };
    if (r.totalCostUsd !== undefined) patch.totalCostUsd = r.totalCostUsd;
    updateMeta(sessionId, initMeta, patch);
    if (r.totalCostUsd !== undefined) {
      const turnCost = prevTotal !== undefined ? ` · 本轮 $${(r.totalCostUsd - prevTotal).toFixed(4)}` : '';
      stderr.write(`── 会话 ${sessionId.slice(0, 8)}${turnCost} · 累计 $${r.totalCostUsd.toFixed(4)}\n`);
      prevTotal = r.totalCostUsd;
    }
    if (r.error) { stderr.write(`错误: ${r.error}\n`); exitCode = 1; return false; }
    return true;
  };

  try {
    if (v.print !== undefined) {
      await turn(v.print);
      stderr.write(`会话 id: ${sessionId}\n`);
    } else {
      stderr.write(`ucode ${VERSION} · 会话 ${sessionId} · /exit 退出\n`);
      for (;;) {
        const line = await reader.read('> ', stderr);
        if (line === null) break;
        const t = line.trim();
        if (!t) continue;
        if (t === '/exit' || t === '/quit') break;
        const ok = await turn(t);
        if (!ok && exitCode === 3) break; // 被其他程序占用时退出;普通错误继续循环
        exitCode = exitCode === 3 ? 3 : 0;
      }
    }
  } finally {
    process.off('SIGINT', onSigint);
    lock.release();
    reader.close();
  }
  return exitCode;
}
