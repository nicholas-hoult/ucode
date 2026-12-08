// 为什么单独测: 「对标 Claude Code 的终端外观」里能脱离终端验证的部分 —— 工具行 / 结果摘要 / diff 预览 /
// spinner 文案 / 欢迎框。错了在界面上的样子: 摘要行数算错、diff 红绿反了、欢迎框右边框参差不齐(中文宽度算错)。
import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/markdown.ts';
import {
  diffPreview, formatTokens, richToolCall, richToolResult, spinnerLabel, welcomeBox, welcomeHeader,
} from '../src/richview.ts';
import { makeStyle, stripAnsi } from '../src/render.ts';

const off = makeStyle(false);
const on = makeStyle(true);

describe('formatTokens', () => {
  it('千以下原样,以上用 k', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(950)).toBe('950');
    expect(formatTokens(1234)).toBe('1.2k');
    expect(formatTokens(12_500)).toBe('12.5k');
  });
});

describe('spinnerLabel', () => {
  it('不到 1 秒只显示提示;之后带耗时、token、中断提示', () => {
    expect(spinnerLabel({ label: '思考中', elapsedMs: 300, tokens: 0 })).toBe('思考中… (esc 中断)');
    expect(spinnerLabel({ label: '思考中', elapsedMs: 12_400, tokens: 0 })).toBe('思考中… (12s · esc 中断)');
    expect(spinnerLabel({ label: '思考中', elapsedMs: 75_000, tokens: 1500 })).toBe('思考中… (1m15s · ↓ 1.5k tokens · esc 中断)');
  });
});

describe('richToolCall', () => {
  it('圆点 + 加粗工具名 + 括号入参', () => {
    expect(richToolCall('Bash', { command: 'npm   test' }, off)).toBe('⏺ Bash(npm test)');
    expect(richToolCall('Read', { file_path: '/a/b.ts' }, off)).toBe('⏺ Read(/a/b.ts)');
    expect(richToolCall('Foo', {}, off)).toBe('⏺ Foo()');
    expect(richToolCall('Bash', { command: 'x' }, on)).toContain('\u001b[1mBash\u001b[22m');
  });
});

describe('diffPreview', () => {
  it('旧行红色减号、新行绿色加号', () => {
    const lines = diffPreview('a\nb', 'c', on, 10);
    expect(lines.map(stripAnsi)).toEqual(['    - a', '    - b', '    + c']);
    expect(lines[0]).toContain('\u001b[31m');
    expect(lines[2]).toContain('\u001b[32m');
  });
  it('超出上限折叠并写明还有多少行', () => {
    const many = Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n');
    const lines = diffPreview('', many, off, 5).map(stripAnsi);
    expect(lines).toHaveLength(6);
    expect(lines[5]).toBe('    … 还有 25 行');
  });
});

describe('richToolResult', () => {
  const t = (name: string, input: any, ok: boolean, content: unknown, ms = 10) =>
    richToolResult({ name, input, ok, content, ms }, off).map(stripAnsi);

  it('Bash: 首行输出 + 其余行数;无输出显示占位', () => {
    expect(t('Bash', { command: 'ls' }, true, 'a\nb\nc')).toEqual(['  ⎿  a … +2 行']);
    expect(t('Bash', { command: 'true' }, true, '')).toEqual(['  ⎿  (无输出)']);
  });
  it('Read / Grep / Glob 用行数描述', () => {
    expect(t('Read', { file_path: '/a' }, true, 'x\ny\nz')).toEqual(['  ⎿  读取 3 行']);
    expect(t('Grep', { pattern: 'x' }, true, 'f1\nf2')).toEqual(['  ⎿  找到 2 行']);
    expect(t('Glob', { pattern: '*' }, true, '')).toEqual(['  ⎿  没有匹配']);
  });
  it('Edit: 摘要带 +/− 行数,后面跟 diff 预览', () => {
    const r = t('Edit', { file_path: '/p/a.ts', old_string: 'x', new_string: 'y\nz' }, true, 'ok');
    expect(r[0]).toBe('  ⎿  已修改 /p/a.ts (+2 −1)');
    expect(r.slice(1)).toEqual(['    - x', '    + y', '    + z']);
  });
  it('Write: 摘要带行数,不展开内容', () => {
    expect(t('Write', { file_path: '/p/n.ts', content: 'a\nb\nc' }, true, 'ok')).toEqual(['  ⎿  已写入 /p/n.ts (3 行)']);
  });
  it('失败: 红色显示首行错误,不展示 diff', () => {
    const lines = richToolResult({ name: 'Edit', input: { file_path: '/a', old_string: 'x', new_string: 'y' }, ok: false, content: 'boom\nmore', ms: 5 }, on);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('\u001b[31m');
    expect(stripAnsi(lines[0])).toBe('  ⎿  boom … +1 行');
  });
  it('耗时 ≥ 1 秒才显示', () => {
    expect(t('Bash', { command: 'x' }, true, 'hi', 2500)).toEqual(['  ⎿  hi (2.5s)']);
  });
});

describe('welcomeHeader', () => {
  it('三行、无边框,含版本、模型和目录', () => {
    const lines = welcomeHeader({ version: '0.0.1', detail: '默认模型 · 会话 abcd1234', dir: '~/proj', width: 60, style: off });
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).not.toContain('╭');
    expect(lines[0]).toContain('ucode 0.0.1');
    expect(lines[1]).toContain('abcd1234');
    expect(lines[2]).toContain('~/proj');
    for (const l of lines) expect(displayWidth(l)).toBeLessThanOrEqual(60);
  });
});

describe('welcomeBox', () => {
  it('圆角框,每行显示宽度一致(含中文)', () => {
    const box = welcomeBox(['✻ ucode 0.0.1', '', '会话 abcd1234 · /help 查看命令'], 60, off);
    expect(box[0].startsWith('╭')).toBe(true);
    expect(box[0].endsWith('╮')).toBe(true);
    expect(box[box.length - 1].startsWith('╰')).toBe(true);
    const w = displayWidth(box[0]);
    for (const l of box) expect(displayWidth(l)).toBe(w);
    expect(box[1]).toBe('│ ✻ ucode 0.0.1' + ' '.repeat(w - displayWidth('│ ✻ ucode 0.0.1') - 1) + '│');
  });
  it('框宽不超过终端宽度;过长内容被截断', () => {
    const box = welcomeBox(['x'.repeat(200)], 40, off);
    for (const l of box) expect(displayWidth(l)).toBeLessThanOrEqual(40);
  });
});
