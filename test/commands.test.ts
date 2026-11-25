import { describe, expect, it } from 'vitest';
import { COMMANDS, completeLine, helpText, parseSlash, resolveCommand } from '../src/commands.ts';

describe('parseSlash', () => {
  it('解析命令与参数', () => {
    expect(parseSlash('/help')).toEqual({ name: 'help', args: '' });
    expect(parseSlash('  /resume  abc 123 ')).toEqual({ name: 'resume', args: 'abc 123' });
    expect(parseSlash('/Model opus')).toEqual({ name: 'model', args: 'opus' });
  });
  it('普通文本与路径不是命令', () => {
    expect(parseSlash('hello')).toBeNull();
    expect(parseSlash('/tmp/notes.md 看看')).toBeNull();
    expect(parseSlash('/')).toBeNull();
    expect(parseSlash('帮我 /help')).toBeNull();
  });
});

describe('resolveCommand', () => {
  it('精确匹配', () => expect(resolveCommand('exit')).toMatchObject({ kind: 'ok', cmd: { name: 'exit' } }));
  it('唯一前缀可执行', () => {
    expect(resolveCommand('he')).toMatchObject({ kind: 'ok', cmd: { name: 'help' } });
    expect(resolveCommand('cl')).toMatchObject({ kind: 'ok', cmd: { name: 'clear' } });
  });
  it('歧义前缀给出候选', () => {
    const r = resolveCommand('c');
    expect(r.kind).toBe('ambiguous');
    if (r.kind === 'ambiguous') expect(r.candidates.map((c) => c.name)).toEqual(expect.arrayContaining(['clear', 'compact', 'cost']));
  });
  it('精确匹配优先于前缀(sessions 不被 s 的歧义影响)', () => {
    expect(resolveCommand('sessions')).toMatchObject({ kind: 'ok', cmd: { name: 'sessions' } });
  });
  it('quit 是 exit 的别名', () => expect(resolveCommand('quit')).toMatchObject({ kind: 'ok', cmd: { name: 'exit' } }));
  it('未知命令给相近建议', () => {
    const r = resolveCommand('hlep');
    expect(r.kind).toBe('unknown');
    if (r.kind === 'unknown') expect(r.suggestions).toContain('help');
    const r2 = resolveCommand('zzzzzz');
    if (r2.kind === 'unknown') expect(r2.suggestions).toEqual([]);
  });
});

describe('completeLine', () => {
  it('补全前缀', () => {
    const [hits, line] = completeLine('/co');
    expect(line).toBe('/co');
    expect(hits).toEqual(['/compact', '/cost']);
  });
  it('只有 / 时列出全部', () => expect(completeLine('/')[0]).toHaveLength(COMMANDS.length));
  it('已有参数或非命令则不补全', () => {
    expect(completeLine('/model op')[0]).toEqual([]);
    expect(completeLine('hello')[0]).toEqual([]);
  });
});

describe('helpText', () => {
  it('列出所有命令', () => {
    const h = helpText();
    for (const c of COMMANDS) expect(h).toContain('/' + c.name);
    expect(h).toContain('Esc');
  });
});
