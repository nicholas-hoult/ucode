// ucode 命令行入口
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { forkSession } from '@anthropic-ai/claude-agent-sdk';
import { baseUrl, deleteKey, login, resolveKey, whoami } from './auth.ts';
import { completeLine, helpText, parseSlash, resolveCommand } from './commands.ts';
import { activeWindowSecs, assertSessionId, historyFile, UUID_RE } from './config.ts';
import { runTurn } from './engine.ts';
import type { TurnControl, TurnResult } from './engine.ts';
import { describeError } from './errors.ts';
import { editInEditor } from './editfile.ts';
import { appendHistory, loadHistoryEntries, shouldRecord } from './history.ts';
import { InterruptTracker, MultilineAssembler, PipeInteraction, TtyInteraction, createLineReader } from './input.ts';
import type { InterruptKind, Interaction } from './input.ts';
import { acquireLock, assertNotActiveElsewhere, SessionActiveElsewhereError, SessionLockedError } from './lock.ts';
import type { SessionLock } from './lock.ts';
import { readMeta, updateMeta } from './meta.ts';
import { TerminalPermissionPolicy } from './permission.ts';
import { listFiles } from './filepick.ts';
import { menuKey, permissionOptions, renderPermissionMenu } from './permmenu.ts';
import type { PermissionPolicy } from './permission.ts';
import { animationEnabled, colorEnabled, colorMode, errorLine, footerLine, formatCost, makeStyle, plainCostLine, Renderer } from './render.ts';
import { welcomeHeader } from './richview.ts';
import { runShell, shellContext } from './shellrun.ts';
import {
  flattenGroups, formatGrouped, groupSessions, listAllSessions, listCwdSessions, marksFor, sdkMtimeProvider, shortenHome,
} from './sessions.ts';
import type { SessionRow } from './sessions.ts';

export { createLineReader };

export const VERSION = '0.0.1';

const HELP = `ucode ${VERSION} — 基于 Claude Agent SDK 构建的命令行工具(BYOK,仅使用 API key)

用法:
  ucode                      进入交互模式(输入 /help 查看斜杠命令)
  ucode -p "提示"             非交互一次性运行
  ucode sessions             按项目目录分组列出最近的会话(--here 只看当前目录)
  ucode login | logout | whoami
选项:
  -r, --resume <id>          续接会话
      --continue             续接当前目录最近的会话
      --fork <id>            分叉会话后在新会话中继续
      --config-dir <dir>     覆盖 CLAUDE_CONFIG_DIR(默认 ~/.claude)
      --allow-tools <a,b>    非交互模式放行的工具白名单
      --active-window <秒>   判定「其他程序正在使用」的窗口(默认 15)
      --model <name>         指定模型
      --here                 sessions: 只列出当前目录的会话
  -h, --help / -v, --version
环境变量: NO_COLOR 关闭颜色;UCODE_PERMISSION_TIMEOUT_SECS 权限询问超时(默认 300,超时按拒绝)
`;

export interface CliIO {
  stdout: { write(s: string): unknown; isTTY?: boolean };
  stderr: { write(s: string): unknown; isTTY?: boolean };
  stdin: NodeJS.ReadableStream;
  /** 测试注入: 覆盖权限策略 */
  policy?: PermissionPolicy;
}

/** 当前正在使用的会话(含锁与活跃检测所需的状态) */
interface Active {
  id: string;
  cwd: string;
  lock: SessionLock;
  getMtime: ReturnType<typeof sdkMtimeProvider>;
  lastSeen?: number;
  /** SDK 报告的会话累计花费(上次记录) */
  prevTotal?: number;
  isNew: boolean;
  /** 元数据 source: 由 ucode 新建/分叉为 ucode,续接他处创建的为 external */
  source: 'ucode' | 'external';
  forkedFrom?: string;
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
        here: { type: 'boolean' },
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
  const cwd0 = process.cwd();
  const cmd = positionals[0];
  const errDepth = colorMode(process.env, stderr);
  const outDepth = colorMode(process.env, stdout);
  const errStyle = makeStyle(errDepth !== 'none', errDepth === 'none' ? '16' : errDepth);
  const outStyle = makeStyle(outDepth !== 'none', outDepth === 'none' ? '16' : outDepth);
  const windowSecs = activeWindowSecs(v['active-window']);

  try {
    if (cmd === 'login') return await login();
    if (cmd === 'logout') {
      stderr.write(deleteKey() ? '已退出登录,key 已删除\n' : '没有已保存的 key\n');
      return 0;
    }
    if (cmd === 'whoami') { stdout.write(whoami() + '\n'); return 0; }
    if (cmd === 'sessions') {
      const rows = v.here ? await listCwdSessions(cwd0) : await listAllSessions();
      stdout.write(formatGrouped(groupSessions(rows, cwd0), {
        now: Date.now(), home: os.homedir(), style: outStyle, cwd: cwd0, marks: (r) => marksFor(r, { windowSecs }),
      }) + '\n');
      return 0;
    }
    if (cmd) { stderr.write(`未知命令: ${cmd}\n\n${HELP}`); return 2; }
  } catch (e) {
    stderr.write(`错误: ${describeError(e)}\n`);
    return 1;
  }

  // ---- 对话模式 ----
  const resolved = resolveKey();
  if (!resolved) { stderr.write('尚未登录: 请运行 ucode login,或设置环境变量 ANTHROPIC_API_KEY\n'); return 1; }

  const modes = [v.resume, v.continue, v.fork].filter((x) => x !== undefined && x !== false).length;
  if (modes > 1) { stderr.write('--resume / --continue / --fork 只能选一个\n'); return 2; }

  /** 取得锁并做活跃检测。失败时抛出(锁已释放) */
  const openSession = async (id: string, cwd: string, o: { isNew: boolean; forkMtime?: number; forkedFrom?: string }): Promise<Active> => {
    const lock = acquireLock(id);
    const getMtime = sdkMtimeProvider(id, cwd);
    const meta = readMeta(id);
    const lastSeen = o.forkMtime ?? meta?.lastSeenMtimeMs;
    if (!o.isNew) {
      try {
        await assertNotActiveElsewhere(id, { getMtimeMs: getMtime, windowSecs, ownLastSeenMtimeMs: lastSeen });
      } catch (e) { lock.release(); throw e; }
    }
    return { id, cwd, lock, getMtime, lastSeen, prevTotal: o.isNew ? 0 : meta?.totalCostUsd, isNew: o.isNew, source: o.isNew || o.forkedFrom ? 'ucode' : (meta?.source ?? 'external'), forkedFrom: o.forkedFrom };
  };

  // 1) 决定会话 id
  let startId: string;
  let startNew = true;
  let forkedFrom: string | undefined;
  let forkMtime: number | undefined;
  try {
    if (v.fork) {
      assertSessionId(v.fork);
      const r = await forkSession(v.fork, { dir: cwd0 });
      startId = r.sessionId;
      forkedFrom = v.fork;
      forkMtime = await sdkMtimeProvider(startId, cwd0)(); // 刚由本进程(经 SDK)写出,不算「他人写入」
      startNew = false; // fork 后的会话已有内容,用 resume 续接
      stderr.write(`已从 ${v.fork} 分叉出新会话 ${startId}\n`);
    } else if (v.resume) {
      assertSessionId(v.resume);
      startId = v.resume;
      startNew = false;
    } else if (v.continue) {
      const rows = await listCwdSessions(cwd0);
      if (rows.length === 0) { stderr.write('当前目录没有可续接的会话\n'); return 1; }
      startId = rows[0].sessionId;
      startNew = false;
    } else {
      startId = randomUUID();
    }
  } catch (e) {
    stderr.write(`错误: ${describeError(e)}\n`);
    return 1;
  }

  // 2) 加锁 + 活跃检测
  let cur: Active;
  try {
    cur = await openSession(startId, cwd0, { isNew: startNew, forkMtime, forkedFrom });
  } catch (e) {
    if (e instanceof SessionLockedError || e instanceof SessionActiveElsewhereError) { stderr.write(`${e.message}\n`); return 3; }
    throw e;
  }

  // 3) 运行
  const interactive = v.print === undefined;
  const tty = interactive && !!(stdin as any).isTTY && !!stderr.isTTY;
  const tracker = new InterruptTracker(2000);
  let lastModel: string | undefined = v.model;
  // 交互 TTY(stdout 与 stderr 都是终端)才启用 Claude Code 风格展示;管道 / -p 输出格式不变
  const rich = tty && !!stdout.isTTY;
  const renderer = new Renderer(stdout, stderr, {
    style: errStyle, animate: animationEnabled(process.env, stderr), rich,
    columns: () => (stdout as { columns?: number }).columns || 80,
  });
  let inter: Interaction | undefined;
  let ttyInter: TtyInteraction | undefined;
  let fileCache: { at: number; files: string[] } | undefined;
  if (interactive) {
    if (tty) {
      const histEntries = loadHistoryEntries(historyFile());
      ttyInter = new TtyInteraction({
        stdin: stdin as NodeJS.ReadStream, out: stderr as unknown as NodeJS.WriteStream,
        history: histEntries.map((e) => e.text),
        historyEntries: histEntries,
        idleCtrlC: (hasInput) => tracker.ctrlC({ busy: false, hasInput }),
        hintText: errStyle.dim('再按一次 Ctrl+C 退出(或输入 /exit)'),
        style: errStyle,
        statusRight: () => (lastModel ? `● ${lastModel}` : '● 默认'),
        editExternally: (text) => editInEditor(text),
        onQueued: (text) => renderer.notice(errStyle.dim(`排队: ${text.split('\n')[0]}`)),
        listFiles: () => {
          // 同一个目录短时间内重复敲 @ 不重新遍历
          if (!fileCache || Date.now() - fileCache.at > 15_000) fileCache = { at: Date.now(), files: listFiles(cwd0) };
          return fileCache.files;
        },
      });
      inter = ttyInter;
    } else {
      inter = new PipeInteraction(stdin, stderr);
    }
  }
  const timeoutSecs = Number(process.env.UCODE_PERMISSION_TIMEOUT_SECS ?? 300);
  const policy: PermissionPolicy = io?.policy ?? new TerminalPermissionPolicy({
    interactive,
    ask: (p, signal) => inter!.readKey(p, signal),
    show: (t) => { renderer.quiet(); stderr.write(t + '\n'); },
    // 交互 TTY: 圆角框 + 编号菜单(↑↓ / 数字键 / Esc);管道输入没有菜单,走文字卡片
    menu: inter?.readChoice
      ? (r, signal) => {
          renderer.quiet();
          const cols = (stderr as { columns?: number }).columns || 80;
          const rows = (stderr as { rows?: number }).rows || 24;
          stderr.write('\n');
          return inter!.readChoice!({
            render: (sel) => renderPermissionMenu({
              ...r, selected: sel, width: cols - 1, maxContent: Math.max(4, rows - 12), style: errStyle,
            }),
            reduce: (sel, key) => menuKey(sel, permissionOptions(r.toolName).length, key),
          }, signal);
        }
      : undefined,
    reason: inter?.readText ? (signal) => inter!.readText!('  说明> ', signal) : undefined,
    style: errStyle,
    allowTools: v['allow-tools']?.split(',').map((x) => x.trim()).filter(Boolean),
    timeoutMs: Number.isFinite(timeoutSecs) && timeoutSecs > 0 ? timeoutSecs * 1000 : 0,
  });

  // ---- 中断 ----
  const abort = { current: undefined as AbortController | undefined };
  let turnActive = false;
  let busyCtl: TurnControl | undefined;
  let exitRequested = false;
  const requestInterrupt = (hard: boolean) => {
    if (busyCtl) busyCtl.interrupt(hard); else abort.current?.abort();
  };
  const onInterruptKey = (kind: InterruptKind) => {
    if (!turnActive) return;
    if (kind === 'esc') {
      if (tracker.esc({ busy: true }) === 'interrupt') { renderer.notice(errStyle.dim('正在中断…')); requestInterrupt(false); }
      return;
    }
    if (tracker.ctrlC({ busy: true }) === 'exit') {
      exitRequested = true;
      renderer.notice(errStyle.dim('正在中断并退出…'));
      requestInterrupt(true);
    } else {
      renderer.notice(errStyle.dim('正在中断…(2 秒内再按 Ctrl+C 退出)'));
      requestInterrupt(false);
    }
  };
  const onSigint = () => {
    if (turnActive) { onInterruptKey('ctrlc'); return; }
    // TTY 空闲时: 与 readline 路径一致(第一次提示、2 秒内第二次退出),防止竞态下误退出
    if (tty && tracker.ctrlC({ busy: false, hasInput: false }) === 'hint') {
      stderr.write(`\n${errStyle.dim('再按一次 Ctrl+C 退出(或输入 /exit)')}\n`);
      return;
    }
    cur.lock.release();
    process.exit(130);
  };
  process.on('SIGINT', onSigint);

  let exitCode = 0;
  let model: string | undefined = v.model;
  let lastTurnCost: number | undefined;
  const initMeta = (a: Active) => () => ({ sessionId: a.id, startedAt: new Date().toISOString(), source: a.source, totalCostUsd: 0, forkedFrom: a.forkedFrom });

  interface TurnOutcome { ok: boolean; interrupted?: boolean; result?: TurnResult }
  const turn = async (prompt: string): Promise<TurnOutcome> => {
    // 一进入就开始监听 Esc/Ctrl+C(包括下面的异步活跃检测期间),避免出现「按了没反应」的窗口
    abort.current = new AbortController();
    turnActive = true;
    const endKeys = inter?.beginTurn(onInterruptKey);
    try {
      return await turnInner(prompt);
    } finally {
      endKeys?.();
      turnActive = false;
      busyCtl = undefined;
      abort.current = undefined;
    }
  };

  const turnInner = async (prompt: string): Promise<TurnOutcome> => {
    const a = cur;
    // 每轮之前复查: 如果期间被其他程序写入则中止
    if (!a.isNew) {
      try {
        await assertNotActiveElsewhere(a.id, { getMtimeMs: a.getMtime, windowSecs, ownLastSeenMtimeMs: a.lastSeen });
      } catch (e) {
        if (e instanceof SessionActiveElsewhereError) { stderr.write(`${e.message}\n`); exitCode = 3; return { ok: false }; }
        throw e;
      }
    }
    const r: TurnResult = await runTurn({
      prompt, sessionId: a.id, isNew: a.isNew, cwd: a.cwd, apiKey: resolved.key, baseUrl: process.env.ANTHROPIC_BASE_URL ? baseUrl() : undefined,
      configDir: v['config-dir'], policy, renderer, abort: abort.current, model, wantContext: tty,
      onControl: (c) => { busyCtl = c; },
    });
    a.isNew = false;
    // 无论正常结束还是被中断,都记录本进程写完后的 mtime 与花费(元数据只写 ucode 自己的目录),锁由调用方在退出时释放
    a.lastSeen = await a.getMtime();
    const patch: Record<string, unknown> = { lastSeenMtimeMs: a.lastSeen };
    if (r.totalCostUsd !== undefined) patch.totalCostUsd = r.totalCostUsd;
    updateMeta(a.id, initMeta(a), patch);
    if (r.model) lastModel = r.model;
    if (r.totalCostUsd !== undefined) {
      const turnCost = a.prevTotal !== undefined ? r.totalCostUsd - a.prevTotal : undefined;
      lastTurnCost = turnCost;
      if (tty) {
        if (rich) stderr.write('\n');
        stderr.write(footerLine({ model: lastModel, sessionId: a.id, turnCostUsd: turnCost, totalCostUsd: r.totalCostUsd, contextPct: r.contextPct }, errStyle) + '\n');
      } else {
        stderr.write(plainCostLine(a.id, turnCost, r.totalCostUsd) + '\n');
      }
      a.prevTotal = r.totalCostUsd;
    }
    if (r.interrupted) {
      stderr.write(errStyle.yellow('已中断') + '\n');
      return { ok: false, interrupted: true, result: r };
    }
    if (r.error) { stderr.write(errorLine(r.error, errStyle) + '\n'); exitCode = 1; return { ok: false, result: r }; }
    return { ok: true, result: r };
  };

  // ---- 斜杠命令 ----
  const say = (t: string) => stderr.write(t + '\n');
  const sessionList = async (numbered: boolean) => {
    const rows = (await listAllSessions()).slice(0, 30);
    const groups = groupSessions(rows, cur.cwd);
    say(formatGrouped(groups, {
      now: Date.now(), home: os.homedir(), style: errStyle, cwd: cur.cwd, numbered,
      marks: (r) => marksFor(r, { windowSecs, currentId: cur.id }),
    }));
    return { rows, flat: flattenGroups(groups) };
  };

  const switchTo = async (row: SessionRow) => {
    if (row.sessionId === cur.id) { say('已经在该会话中'); return; }
    const target = row.cwd ?? cur.cwd;
    if (target !== cur.cwd && !fs.existsSync(target)) { say(errorLine(`该会话的工作目录已不存在: ${target}`, errStyle)); return; }
    let next: Active;
    try {
      next = await openSession(row.sessionId, target, { isNew: false });
    } catch (e) {
      if (e instanceof SessionLockedError || e instanceof SessionActiveElsewhereError) { say(e.message); return; }
      throw e;
    }
    cur.lock.release();
    const moved = target !== cur.cwd;
    cur = next;
    say(`已切换到会话 ${next.id.slice(0, 8)}${moved ? `,工作目录: ${shortenHome(target, os.homedir())}` : ''}`);
  };

  /** 返回 true 表示退出 REPL */
  const runCommand = async (name: string, args: string): Promise<boolean> => {
    const r = resolveCommand(name);
    if (r.kind === 'ambiguous') { say(`/${name} 有多个匹配: ${r.candidates.map((c) => '/' + c.name).join(' ')}`); return false; }
    if (r.kind === 'unknown') {
      const hint = r.suggestions.length ? `,你是不是想输入: ${r.suggestions.map((x) => '/' + x).join(' ')}` : '';
      say(`未知命令 /${name}${hint}(输入 /help 查看全部)`);
      return false;
    }
    switch (r.cmd.name) {
      case 'help': say(helpText()); return false;
      case 'exit': return true;
      case 'key': say(whoami()); return false;
      case 'model':
        if (!args) say(`当前模型: ${lastModel ?? '(默认,由 SDK 与 settings 决定)'}`);
        else { model = args.trim(); say(`之后的轮次将使用模型 ${model}`); }
        return false;
      case 'cost':
        if (cur.prevTotal === undefined || (cur.isNew && cur.prevTotal === 0)) say('本会话还没有花费记录');
        else say(`本会话累计 ${formatCost(cur.prevTotal)}${lastTurnCost !== undefined ? ` · 上一轮 ${formatCost(lastTurnCost)}` : ''}(SDK 估算值,非账单)`);
        return false;
      case 'sessions': await sessionList(false); return false;
      case 'clear': {
        const next = await openSession(randomUUID(), cur.cwd, { isNew: true });
        const oldId = cur.id;
        cur.lock.release();
        cur = next;
        lastTurnCost = undefined;
        say(`已开启新会话 ${next.id.slice(0, 8)}(旧会话 ${oldId.slice(0, 8)} 保留,可用 /resume ${oldId.slice(0, 8)} 恢复)`);
        return false;
      }
      case 'resume': {
        let row: SessionRow | undefined;
        const arg = args.trim();
        if (arg) {
          const rows = await listAllSessions();
          const hits = rows.filter((x) => x.sessionId.startsWith(arg));
          if (hits.length > 1) { say(`前缀 ${arg} 匹配到多个会话,请多输入几位`); return false; }
          row = hits[0] ?? (UUID_RE.test(arg) ? { sessionId: arg, cwd: cur.cwd, lastModified: 0, summary: '' } : undefined);
          if (!row) { say(`找不到会话 ${arg}(可用 /sessions 查看)`); return false; }
        } else {
          const { flat } = await sessionList(true);
          if (flat.length === 0) return false;
          const ans = (await inter!.readLine('选择编号或 id 前缀(回车取消): '))?.trim();
          if (!ans) { say('已取消'); return false; }
          row = /^\d+$/.test(ans) ? flat[Number(ans) - 1] : flat.find((x) => x.sessionId.startsWith(ans));
          if (!row) { say('无效的选择'); return false; }
        }
        await switchTo(row);
        return false;
      }
      case 'compact': {
        if (cur.isNew) { say('当前会话还没有内容,无需压缩'); return false; }
        const o = await turn('/compact');
        if (o.ok && !o.result?.compacted) say(errStyle.yellow('SDK 没有返回压缩边界(compact_boundary),可能未执行压缩'));
        return false;
      }
    }
    return false;
  };

  // ---- 读取一条完整输入(含多行) ----
  const asm = new MultilineAssembler();
  const readInput = async (): Promise<{ text: string; block: boolean } | null> => {
    for (;;) {
      const line = await inter!.readPrompt({ continuing: asm.continuing });
      if (line === null) {
        const rest = asm.flush();
        return rest === undefined || tty ? null : { text: rest, block: true };
      }
      // 输入框里手动换行(Alt+Enter / `\` + 回车 / 粘贴)得到的多行文本: 整条提交,且不当作斜杠命令
      if (line.includes('\n') && !asm.continuing) return { text: line, block: true };
      let r: ReturnType<MultilineAssembler['push']> = { done: false };
      for (const l of line.split('\n')) { r = asm.push(l); if (r.done) break; }
      if (r.done) return { text: r.text, block: asm.lastWasBlock };
    }
  };

  try {
    if (v.print !== undefined) {
      const o = await turn(v.print);
      if (o.interrupted) exitCode = 130;
      stderr.write(`会话 id: ${cur.id}\n`);
    } else {
      if (rich) {
        const cols = (stdout as { columns?: number }).columns || 80;
        say(welcomeHeader({
          version: VERSION,
          detail: `${v.model ?? '默认模型'} · 会话 ${cur.id.slice(0, 8)}`,
          dir: shortenHome(cur.cwd, os.homedir()),
          width: Math.max(24, cols - 1),
          style: errStyle,
        }).join('\n'));
        say('');
      } else if (tty) say(errStyle.dim(`ucode ${VERSION} · 基于 Claude Agent SDK 构建 · 会话 ${cur.id.slice(0, 8)} · /help 查看命令 · Esc 中断`));
      else say(`ucode ${VERSION} · 会话 ${cur.id} · /exit 退出`);
      const pending: string[] = [];
      const shellNotes: string[] = [];
      for (;;) {
        const queued = pending.shift();
        const inp = queued !== undefined ? { text: queued, block: queued.includes('\n') } : await readInput();
        if (inp === null) break;
        if (queued !== undefined) stderr.write(`${errStyle.pick('❯')} ${queued.split('\n')[0]}\n`);
        const t = inp.text.trim();
        if (!t) continue;
        if (ttyInter && shouldRecord(inp.text, undefined)) { appendHistory(historyFile(), inp.text); ttyInter.remember(inp.text); }
        if (!inp.block && t.startsWith('!')) {
          const cmd = t.slice(1).trim();
          if (!cmd) { say('用法: !命令    例如 !ls'); continue; }
          const ran = runShell(cmd, cur.cwd);
          say(ran.output || '(无输出)');
          shellNotes.push(shellContext(cmd, ran.output || '(无输出)', ran.code));
          continue;
        }
        const slash = inp.block ? null : parseSlash(t);
        if (slash) {
          if (await runCommand(slash.name, slash.args)) break;
          if (exitRequested) { exitCode = 130; break; }
          if (exitCode === 3) break;
          exitCode = 0;
          continue;
        }
        const prompt = shellNotes.length ? `${shellNotes.join('\n\n')}\n\n${t}` : t;
        shellNotes.length = 0;
        const o = await turn(prompt);
        pending.push(...(ttyInter?.drainQueue() ?? []));
        if (exitRequested) { exitCode = 130; break; }
        if (!o.ok && exitCode === 3) break; // 被其他程序占用时退出;普通错误继续循环
        exitCode = exitCode === 3 ? 3 : 0;
      }
    }
  } finally {
    process.off('SIGINT', onSigint);
    cur.lock.release();
    inter?.close();
  }
  return exitCode;
}
