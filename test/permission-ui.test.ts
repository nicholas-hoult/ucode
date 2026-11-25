import { describe, expect, it } from 'vitest';
import { countLines, describeToolRequest, formatPermissionCard, formatPermissionDetail, TerminalPermissionPolicy } from '../src/permission.ts';
import { makeStyle, stripAnsi } from '../src/render.ts';

const s = makeStyle(false);

describe('describeToolRequest', () => {
  it('Bash 显示命令', () => {
    const d = describeToolRequest('Bash', { command: 'rm -rf build', description: '清理' });
    expect(d.summary).toBe('rm -rf build');
  });
  it('Edit 显示路径与 +N −M', () => {
    const d = describeToolRequest('Edit', { file_path: '/a/b.ts', old_string: 'a\nb', new_string: 'a\nb\nc\nd' });
    expect(d.summary).toBe('/a/b.ts  (+4 −2)');
  });
  it('Write 显示路径与行数', () => {
    expect(describeToolRequest('Write', { file_path: '/x.md', content: '1\n2\n3\n' }).summary).toBe('/x.md  (新内容 3 行)');
  });
  it('MultiEdit 汇总多处修改', () => {
    const d = describeToolRequest('MultiEdit', { file_path: '/m.ts', edits: [{ old_string: 'a', new_string: 'b\nc' }, { old_string: 'x', new_string: '' }] });
    expect(d.summary).toBe('/m.ts  (2 处修改, +2 −2)');
  });
  it('其他工具回退到通用摘要', () => expect(describeToolRequest('Foo', { url: 'http://x' }).summary).toBe('http://x'));
  it('countLines', () => {
    expect(countLines('')).toBe(0);
    expect(countLines('a')).toBe(1);
    expect(countLines('a\nb\n')).toBe(2);
  });
});

describe('formatPermissionCard / Detail', () => {
  it('卡片包含工具名、摘要与统一选项文案', () => {
    const c = formatPermissionCard('Bash', { command: 'npm test' }, s);
    expect(c).toContain('Bash');
    expect(c).toContain('npm test');
    expect(c).toContain('[y] 允许');
    expect(c).toContain('[n] 拒绝');
    expect(c).toContain('[a] 本会话总是允许');
    expect(c).toContain('[d] 查看详情');
  });
  it('带颜色时仍可剥离成同样文本', () => {
    expect(stripAnsi(formatPermissionCard('Bash', { command: 'ls' }, makeStyle(true)))).toBe(formatPermissionCard('Bash', { command: 'ls' }, s));
  });
  it('Edit 详情是 -/+ 行 diff 预览,过长截断', () => {
    const old_string = Array.from({ length: 30 }, (_, i) => `old${i}`).join('\n');
    const d = formatPermissionDetail('Edit', { file_path: '/f', old_string, new_string: 'new' }, s);
    expect(d).toContain('- old0');
    expect(d).toContain('+ new');
    expect(d).toMatch(/省略 \d+ 行/);
  });
  it('Bash 详情显示完整命令(不截断到 80 字符)', () => {
    const cmd = 'echo ' + 'x'.repeat(200);
    expect(formatPermissionDetail('Bash', { command: cmd }, s)).toContain(cmd);
  });
});

describe('TerminalPermissionPolicy: 新交互', () => {
  const req = (toolName: string, input: Record<string, unknown> = {}) => ({ sessionId: 's', toolName, input });
  it('d 先显示详情再继续询问', async () => {
    const shown: string[] = [];
    const answers = ['d', 'y'];
    const p = new TerminalPermissionPolicy({ interactive: true, show: (t) => shown.push(t), ask: async () => answers.shift() ?? null });
    const d = await p.decide(req('Bash', { command: 'echo hi-detail' }));
    expect(d).toMatchObject({ allow: true, method: 'user' });
    expect(shown.length).toBeGreaterThanOrEqual(2); // 卡片 + 详情
    expect(shown.join('\n')).toContain('echo hi-detail');
  });
  it('超时按拒绝处理,绝不自动允许', async () => {
    const p = new TerminalPermissionPolicy({ interactive: true, timeoutMs: 30, ask: (_p, signal) => new Promise((r) => signal?.addEventListener('abort', () => r(null))) });
    const d = await p.decide(req('Bash'));
    expect(d.allow).toBe(false);
    expect(d.message).toContain('超时');
  });
  it('中断信号 → 拒绝', async () => {
    const ac = new AbortController();
    const p = new TerminalPermissionPolicy({ interactive: true, ask: (_p, signal) => new Promise((r) => signal?.addEventListener('abort', () => r(null))) });
    const pending = p.decide(req('Bash'), ac.signal);
    ac.abort();
    expect(await pending).toMatchObject({ allow: false, method: 'abort' });
  });
  it('未知输入与 Esc(\\u001b)都拒绝', async () => {
    const answers = ['x', '\u001b'];
    const p = new TerminalPermissionPolicy({ interactive: true, ask: async () => answers.shift() ?? null });
    expect((await p.decide(req('Bash'))).allow).toBe(false);
    expect((await p.decide(req('Bash'))).allow).toBe(false);
  });
});
