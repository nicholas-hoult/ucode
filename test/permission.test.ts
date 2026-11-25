import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashInput, makeCanUseTool, MockPermissionPolicy, TerminalPermissionPolicy } from '../src/permission.ts';

let tmp: string;
let oldHome: string | undefined;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-perm-'));
  oldHome = process.env.HOME;
  process.env.HOME = tmp;
});
afterEach(() => { process.env.HOME = oldHome; fs.rmSync(tmp, { recursive: true, force: true }); });

const req = (toolName: string, input: Record<string, unknown> = {}) => ({ sessionId: 's1', toolName, input });
const answers = (...a: Array<string | null>) => {
  const prompts: string[] = [];
  return { prompts, ask: async (p: string) => { prompts.push(p); return a.shift() ?? null; } };
};

describe('TerminalPermissionPolicy', () => {
  it('只读工具自动允许,不询问', async () => {
    const a = answers();
    const p = new TerminalPermissionPolicy({ interactive: true, ask: a.ask });
    for (const t of ['Read', 'Glob', 'Grep', 'WebFetch']) {
      expect(await p.decide(req(t))).toMatchObject({ allow: true, method: 'auto-readonly' });
    }
    expect(a.prompts).toHaveLength(0);
  });

  it('交互: y 允许 / N 拒绝 / 空行拒绝 / EOF 拒绝', async () => {
    const a = answers('y', 'n', '', null);
    const p = new TerminalPermissionPolicy({ interactive: true, ask: a.ask });
    expect((await p.decide(req('Bash'))).allow).toBe(true);
    expect((await p.decide(req('Bash'))).allow).toBe(false);
    expect((await p.decide(req('Bash'))).allow).toBe(false);
    expect((await p.decide(req('Bash'))).allow).toBe(false);
    expect(a.prompts[0]).toContain('[y/N/a(本会话总是)]');
  });

  it('a = 本会话总是: 之后同一工具不再询问', async () => {
    const a = answers('a');
    const p = new TerminalPermissionPolicy({ interactive: true, ask: a.ask });
    expect(await p.decide(req('Edit'))).toMatchObject({ allow: true, method: 'user-always' });
    expect(await p.decide(req('Edit'))).toMatchObject({ allow: true, method: 'session-always' });
    expect((await p.decide(req('Bash'))).method).toBe('user'); // 其他工具仍需询问(EOF→拒绝)
    expect(a.prompts).toHaveLength(2);
  });

  it('非交互默认拒绝并说明,白名单可放行', async () => {
    const a = answers();
    const p = new TerminalPermissionPolicy({ interactive: false, ask: a.ask, allowTools: ['Bash'] });
    const d = await p.decide(req('Write'));
    expect(d).toMatchObject({ allow: false, method: 'noninteractive-deny' });
    expect(d.message).toContain('--allow-tools Write');
    expect(await p.decide(req('Bash'))).toMatchObject({ allow: true, method: 'allowlist' });
    expect(a.prompts).toHaveLength(0);
  });
});

describe('canUseTool 适配与审计', () => {
  const opts = { signal: new AbortController().signal } as any;

  it('mock 策略可注入;决定映射到 SDK 结果', async () => {
    const mock = new MockPermissionPolicy((r) => r.toolName !== 'Bash');
    const can = makeCanUseTool(mock, 'sess-1');
    expect(await can('Write', { file_path: '/x' }, opts)).toMatchObject({ behavior: 'allow' });
    expect(await can('Bash', { command: 'rm -rf /' }, opts)).toMatchObject({ behavior: 'deny' });
    expect(mock.calls.map((c) => c.toolName)).toEqual(['Write', 'Bash']);
  });

  it('审计只记录工具名与入参 sha256 前 12 位,不含入参内容', async () => {
    const secret = 'SUPER-SECRET-TOKEN-xyz-123';
    const can = makeCanUseTool(new MockPermissionPolicy(() => true), 'sess-2');
    const input = { command: `curl -H "Authorization: ${secret}" example.com` };
    await can('Bash', input, opts);
    const raw = fs.readFileSync(path.join(tmp, '.config', 'ucode', 'audit.jsonl'), 'utf8');
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain('curl');
    const line = JSON.parse(raw.trim().split('\n')[0]);
    expect(line).toMatchObject({ sessionId: 'sess-2', tool: 'Bash', decision: 'allow', method: 'mock' });
    expect(line.inputSha12).toBe(hashInput(input));
    expect(line.inputSha12).toMatch(/^[0-9a-f]{12}$/);
    expect(typeof line.ts).toBe('string');
    expect(Object.keys(line).sort()).toEqual(['decision', 'inputSha12', 'method', 'sessionId', 'tool', 'ts']);
  });

  it('策略抛异常时 fail-closed(拒绝)', async () => {
    const can = makeCanUseTool({ decide: async () => { throw new Error('boom'); } }, 's');
    expect((await can('Bash', {}, opts))?.behavior).toBe('deny');
  });
});
