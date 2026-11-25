// 端到端: 真实启动 ucode 进程 + SDK 子进程,对接本地 mock Messages 服务。HOME 指向临时目录。
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FAKE_KEY, findJsonl, makeEnv, runCli, walkFiles, type TestEnv } from './helpers.ts';
import { startMockServer, type MockServer } from './mock-server.ts';

let mock: MockServer;
let t: TestEnv;
beforeAll(async () => { mock = await startMockServer(); });
afterAll(async () => { await mock.close(); });
beforeEach(() => {
  mock.forceStatus = null;
  mock.requests.length = 0;
  t = makeEnv({ ANTHROPIC_BASE_URL: mock.url });
});
afterEach(() => t.cleanup());

const sidFrom = (stderr: string) => /会话 id: ([0-9a-f-]{36})/.exec(stderr)?.[1]!;
const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

describe('-p 非交互', () => {
  it('流式输出、显示花费、会话落盘、元数据在 ucode 目录', async () => {
    const r = await runCli(t, ['-p', '你好']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('mock回复:你好');
    expect(r.stderr).toMatch(/累计 \$\d/);
    const id = sidFrom(r.stderr);
    expect(id).toBeTruthy();
    expect(findJsonl(t.home, id)).toBeTruthy();
    const meta = JSON.parse(fs.readFileSync(path.join(t.home, '.config/ucode/meta', `${id}.json`), 'utf8'));
    expect(meta).toMatchObject({ sessionId: id, source: 'ucode' });
    expect(meta.totalCostUsd).toBeGreaterThan(0);
    // 结束后锁已释放
    expect(fs.readdirSync(path.join(t.home, '.config/ucode/locks'))).toEqual([]);
  });

  it('保持 SDK 默认标识(不伪装),key 经 x-api-key 发送,不含订阅令牌', async () => {
    await runCli(t, ['-p', '你好'], { env: { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-should-not-pass' } });
    const msg = mock.requests.find((r) => r.path.endsWith('/v1/messages'))!;
    expect(msg.headers['x-api-key']).toBe(FAKE_KEY);
    expect(String(msg.headers['user-agent'])).toMatch(/agent-sdk/);
    expect(JSON.stringify(mock.requests.map((r) => r.headers))).not.toContain('oauth-should-not-pass');
  });

  it('任何文件(会话、元数据、审计、配置)中都不含 API key', async () => {
    await runCli(t, ['-p', 'TOOL:Bash 干活'], { env: { } });
    for (const f of walkFiles(t.home)) {
      expect(fs.readFileSync(f).toString('latin1'), f).not.toContain(FAKE_KEY);
    }
  });

  it('ucode 不在 ~/.claude 下写入自有文件(锁/元数据/审计)', async () => {
    await runCli(t, ['-p', 'TOOL:Bash 干活']);
    const claudeFiles = walkFiles(path.join(t.home, '.claude')).map((f) => path.relative(t.home, f));
    // 会话 JSONL 所在的 projects/ 由 SDK 写入;其余路径不应出现 ucode 的任何文件
    expect(claudeFiles.filter((f) => !f.startsWith('.claude/projects/') && /lock|meta|audit|ucode/i.test(f))).toEqual([]);
    expect(claudeFiles.filter((f) => f.startsWith('.claude/projects/') && !f.endsWith('.jsonl'))).toEqual([]);
    expect(fs.existsSync(path.join(t.home, '.config/ucode/audit.jsonl'))).toBe(true);
  });

  it('默认拒绝需审批的工具并说明;--allow-tools 可放行', async () => {
    const r1 = await runCli(t, ['-p', 'TOOL:Bash 干活']);
    expect(r1.stderr).toContain('已拒绝 Bash');
    expect(r1.stderr).toContain('--allow-tools Bash');
    expect(fs.existsSync(path.join(t.cwd, 'ucode-mock-touched.txt'))).toBe(false);
    const r2 = await runCli(t, ['--allow-tools', 'Bash', '-p', 'TOOL:Bash 干活']);
    expect(r2.stderr).not.toContain('已拒绝');
    expect(fs.existsSync(path.join(t.cwd, 'ucode-mock-touched.txt'))).toBe(true);
    const audit = fs.readFileSync(path.join(t.home, '.config/ucode/audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(audit.map((a) => a.method)).toEqual(['noninteractive-deny', 'allowlist']);
  });

  it('没有 key 时给出明确提示', async () => {
    const r = await runCli(t, ['-p', 'hi'], { env: { ANTHROPIC_API_KEY: '' } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('ucode login');
  });
});

describe('交互模式', () => {
  it('读取多行输入;审批回答 y 后工具执行;/exit 退出', async () => {
    const r = await runCli(t, [], { input: 'TOOL:Bash 干活\ny\n你好\n/exit\n' });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('允许工具 Bash');
    expect(fs.existsSync(path.join(t.cwd, 'ucode-mock-touched.txt'))).toBe(true);
    expect(r.stdout).toContain('工具已执行完毕');
    expect(r.stdout).toContain('mock回复:你好');
    const audit = fs.readFileSync(path.join(t.home, '.config/ucode/audit.jsonl'), 'utf8');
    expect(audit).toContain('"method":"user"');
  });
  it('回答 N 则拒绝', async () => {
    const r = await runCli(t, [], { input: 'TOOL:Bash 干活\nn\n/exit\n' });
    expect(r.stderr).toContain('已拒绝 Bash');
    expect(fs.existsSync(path.join(t.cwd, 'ucode-mock-touched.txt'))).toBe(false);
  });
});

describe('sessions / resume / continue / fork', () => {
  it('sessions 按时间倒序,摘要为第一条用户消息前 40 字', async () => {
    const long = '这是一条很长很长的第一条用户消息,'.repeat(5);
    const a = sidFrom((await runCli(t, ['-p', long])).stderr);
    await new Promise((r) => setTimeout(r, 1100));
    const b = sidFrom((await runCli(t, ['-p', '第二个会话'])).stderr);
    const r = await runCli(t, ['sessions']);
    const lines = r.stdout.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(b);
    expect(lines[0]).toContain('第二个会话');
    expect(lines[1]).toContain(a);
    expect(lines[1]).toContain(Array.from(long).slice(0, 40).join(''));
    expect(lines[1]).not.toContain(Array.from(long).slice(0, 41).join(''));
    expect(lines[1]).toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
  });

  it('sessions 遇到损坏的 JSONL 不报错', async () => {
    const id = sidFrom((await runCli(t, ['-p', '正常会话'])).stderr);
    const dir = path.dirname(findJsonl(t.home, id)!);
    fs.writeFileSync(path.join(dir, `${randomUUID()}.jsonl`), '这不是 JSON\n\u0000\u0001garbage');
    const r = await runCli(t, ['sessions']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('正常会话');
  });

  it('空目录提示', async () => {
    const r = await runCli(t, ['sessions']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('没有会话');
  });

  it('--resume 续接: 历史被带上,仍是同一会话,且紧接着续接不会被误判为「他人在用」', async () => {
    const id = sidFrom((await runCli(t, ['-p', '记住数字42'])).stderr);
    mock.requests.length = 0;
    const r = await runCli(t, ['-r', id, '-p', '我刚才说了什么']);
    expect(r.code).toBe(0);
    expect(sidFrom(r.stderr)).toBe(id);
    const body = mock.requests.filter((q) => q.path.endsWith('/v1/messages')).at(-1)!.body;
    expect(JSON.stringify(body.messages)).toContain('记住数字42');
    expect(r.stderr).toMatch(/本轮 \$/);
    expect(JSON.parse(fs.readFileSync(path.join(t.home, '.config/ucode/meta', `${id}.json`), 'utf8')).totalCostUsd).toBeGreaterThan(0.0002);
    expect((await runCli(t, ['sessions'])).stdout.trim().split('\n')).toHaveLength(1);
  });

  it('--continue 续接最近一个', async () => {
    await runCli(t, ['-p', '较早的']);
    await new Promise((r) => setTimeout(r, 1100));
    const b = sidFrom((await runCli(t, ['-p', '较新的'])).stderr);
    const r = await runCli(t, ['--continue', '-p', '继续']);
    expect(sidFrom(r.stderr)).toBe(b);
  });

  it('--fork 分叉出新会话,原会话文件不变', async () => {
    const id = sidFrom((await runCli(t, ['-p', '原始对话'])).stderr);
    const orig = findJsonl(t.home, id)!;
    const before = sha(orig);
    mock.requests.length = 0;
    const r = await runCli(t, ['--fork', id, '-p', '分叉后追问']);
    expect(r.code).toBe(0);
    const nid = sidFrom(r.stderr);
    expect(nid).not.toBe(id);
    expect(findJsonl(t.home, nid)).toBeTruthy();
    expect(sha(orig)).toBe(before);
    expect(JSON.stringify(mock.requests.filter((q) => q.path.endsWith('/v1/messages')).at(-1)!.body.messages)).toContain('原始对话');
    const meta = JSON.parse(fs.readFileSync(path.join(t.home, '.config/ucode/meta', `${nid}.json`), 'utf8'));
    expect(meta.forkedFrom).toBe(id);
  });

  it('--config-dir 覆盖会话存放位置', async () => {
    const cfg = path.join(t.home, 'alt-claude');
    const r = await runCli(t, ['--config-dir', cfg, '-p', '你好']);
    const id = sidFrom(r.stderr);
    expect(walkFiles(path.join(cfg, 'projects')).some((f) => f.endsWith(`${id}.jsonl`))).toBe(true);
    expect(findJsonl(t.home, id)).toBeUndefined();
    expect((await runCli(t, ['--config-dir', cfg, 'sessions'])).stdout).toContain(id);
  });

  it('无效 id 被拒绝', async () => {
    const r = await runCli(t, ['-r', '../../x', '-p', 'x']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('无效的会话 id');
  });
});

describe('互斥锁与活跃检测(端到端)', () => {
  it('另一个 ucode 进程持有锁 → 拒绝续接并提示 --fork', async () => {
    const id = sidFrom((await runCli(t, ['-p', '开局'])).stderr);
    const sleeper = spawn('sleep', ['60']);
    try {
      const lockFile = path.join(t.home, '.config/ucode/locks', `${id}.lock`);
      fs.writeFileSync(lockFile, JSON.stringify({ pid: sleeper.pid, startedAt: new Date().toISOString() }));
      const r = await runCli(t, ['-r', id, '-p', '再来']);
      expect(r.code).toBe(3);
      expect(r.stderr).toContain('已被另一个 ucode 进程占用');
      expect(r.stderr).toContain('--fork');
      expect(fs.existsSync(lockFile)).toBe(true); // 没有误删别人的锁
      // 分叉可以绕开
      const f = await runCli(t, ['--fork', id, '-p', '分叉']);
      expect(f.code).toBe(0);
    } finally { sleeper.kill(); }
  });

  it('陈旧锁(持有者已死)被自动回收', async () => {
    const id = sidFrom((await runCli(t, ['-p', '开局'])).stderr);
    const lockFile = path.join(t.home, '.config/ucode/locks', `${id}.lock`);
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 2 ** 22 - 3, startedAt: 'x' }));
    const r = await runCli(t, ['-r', id, '-p', '再来', '--active-window', '0']);
    expect(r.code).toBe(0);
  });

  it('JSONL 刚被其他程序修改 → 拒绝续接,提示 --fork;--fork 与 --active-window 0 可绕开', async () => {
    const id = sidFrom((await runCli(t, ['-p', '开局'])).stderr);
    const f = findJsonl(t.home, id)!;
    await new Promise((r) => setTimeout(r, 1100));
    fs.utimesSync(f, new Date(), new Date()); // 模拟原版 Claude Code 刚写入
    const r = await runCli(t, ['-r', id, '-p', '再来']);
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('该会话正在被其他程序使用');
    expect(r.stderr).toContain('--fork');
    expect(fs.readdirSync(path.join(t.home, '.config/ucode/locks'))).toEqual([]); // 拒绝后锁已释放
    expect((await runCli(t, ['--fork', id, '-p', '分叉'])).code).toBe(0);
    expect((await runCli(t, ['-r', id, '-p', '再来', '--active-window', '0'])).code).toBe(0);
  });

  it('窗口已过(mtime 很旧)的会话可正常续接', async () => {
    const id = sidFrom((await runCli(t, ['-p', '开局'])).stderr);
    const f = findJsonl(t.home, id)!;
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(f, old, old);
    expect((await runCli(t, ['-r', id, '-p', '再来'])).code).toBe(0);
  });

  it('两个 ucode 同时续接同一会话,只有一个能写', async () => {
    const id = sidFrom((await runCli(t, ['-p', '开局'])).stderr);
    const f = findJsonl(t.home, id)!;
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(f, old, old);
    const rs = await Promise.all([runCli(t, ['-r', id, '-p', 'A']), runCli(t, ['-r', id, '-p', 'B'])]);
    const codes = rs.map((r) => r.code).sort();
    expect(codes).toEqual([0, 3]);
  });
});

describe('错误提示(本地 mock 注入)', () => {
  // SDK 默认会对 API 错误做指数退避重试(耗时很长),测试里关掉重试以便快速断言
  const fast = { env: { CLAUDE_CODE_MAX_RETRIES: '0' } };
  it('401 → key 无效或已删除', async () => {
    mock.forceStatus = 401;
    const r = await runCli(t, ['-p', '你好'], fast);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('key 无效或已删除');
    expect(r.stderr).not.toContain(FAKE_KEY);
    expect(r.stdout).not.toContain('Invalid API key');
  });
  it('402 → 额度已用完', async () => {
    mock.forceStatus = 402;
    const r = await runCli(t, ['-p', '你好'], fast);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('额度已用完');
    expect(r.stderr).toContain('platform.claude.com');
  });
  it('429 / 529 → 请稍后重试', async () => {
    for (const st of [429, 529]) {
      mock.forceStatus = st;
      const r = await runCli(t, ['-p', '你好'], fast);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('请稍后重试');
    }
  });
});

describe('whoami / logout', () => {
  it('whoami 只显示末 4 位', async () => {
    const r = await runCli(t, ['whoami']);
    expect(r.stdout).toContain('****1234');
    expect(r.stdout).not.toContain(FAKE_KEY);
  });
  it('未登录', async () => {
    expect((await runCli(t, ['whoami'], { env: { ANTHROPIC_API_KEY: '' } })).stdout).toContain('未登录');
  });
  it('login(管道输入)→ whoami → logout,全程不泄漏 key', async () => {
    const env = { ANTHROPIC_API_KEY: '' };
    const l = await runCli(t, ['login'], { input: FAKE_KEY + '\n', env });
    expect(l.code).toBe(0);
    expect(l.stderr).toContain('****1234');
    expect(l.stdout + l.stderr).not.toContain(FAKE_KEY);
    expect(mock.requests.at(-1)!.body.max_tokens).toBe(1);
    const cred = path.join(t.home, '.config/ucode/credentials');
    expect(fs.statSync(cred).mode & 0o777).toBe(0o600);
    expect((await runCli(t, ['whoami'], { env })).stdout).toContain('****1234');
    expect((await runCli(t, ['-p', '你好'], { env })).code).toBe(0); // 用存储的 key 工作
    await runCli(t, ['logout'], { env });
    expect(fs.existsSync(cred)).toBe(false);
  });
  it('login 遇到 401 不保存', async () => {
    mock.forceStatus = 401;
    const l = await runCli(t, ['login'], { input: FAKE_KEY + '\n', env: { ANTHROPIC_API_KEY: '' } });
    expect(l.code).toBe(1);
    expect(l.stderr).toContain('key 无效或已删除');
    expect(fs.existsSync(path.join(t.home, '.config/ucode/credentials'))).toBe(false);
  });
});
