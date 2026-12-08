import { describe, expect, it } from 'vitest';
import {
  animationEnabled, colorEnabled, colorMode, errorLine, footerLine, formatCost, formatDuration, makeStyle,
  stripAnsi, summarizeToolResult, toolCallLine, toolResultLine, truncate,
} from '../src/render.ts';

const tty = { isTTY: true };
const pipe = { isTTY: false };

describe('颜色开关', () => {
  it('TTY 默认开启', () => expect(colorEnabled({ TERM: 'xterm-256color' }, tty)).toBe(true));
  it('非 TTY 关闭', () => expect(colorEnabled({}, pipe)).toBe(false));
  it('NO_COLOR 非空即关闭(即使是 TTY)', () => {
    expect(colorEnabled({ NO_COLOR: '1' }, tty)).toBe(false);
    expect(colorEnabled({ NO_COLOR: '' }, tty)).toBe(true); // 规范: 空值视为未设置
  });
  it('TERM=dumb 关闭', () => expect(colorEnabled({ TERM: 'dumb' }, tty)).toBe(false));
  it('动画: 仅 TTY 且 非 dumb', () => {
    expect(animationEnabled({}, tty)).toBe(true);
    expect(animationEnabled({}, pipe)).toBe(false);
    expect(animationEnabled({ TERM: 'dumb' }, tty)).toBe(false);
  });
  it('COLORTERM=truecolor 用 rgb,否则 256 或 16', () => {
    expect(colorMode({ COLORTERM: 'truecolor', TERM: 'xterm-256color' }, tty)).toBe('true');
    expect(colorMode({ TERM: 'xterm-256color' }, tty)).toBe('256');
    expect(colorMode({ TERM: 'xterm' }, tty)).toBe('16');
    expect(colorMode({ NO_COLOR: '1', COLORTERM: 'truecolor' }, tty)).toBe('none');
  });
  it('真彩色横线 / 次要字 / 选中色用抓帧得到的 rgb', () => {
    const s = makeStyle(true, 'true');
    expect(s.rule('─')).toBe('\u001b[38;2;136;136;136m─\u001b[39m');
    expect(s.muted('x')).toBe('\u001b[38;2;153;153;153mx\u001b[39m');
    expect(s.pick('x')).toBe('\u001b[38;2;177;185;249mx\u001b[39m');
    expect(makeStyle(false, 'true').rule('─')).toBe('─');
  });
  it('关闭时样式函数原样返回,开启时加 ANSI 且可剥离', () => {
    const off = makeStyle(false);
    expect(off.red('x')).toBe('x');
    const on = makeStyle(true);
    expect(on.red('x')).toContain('\u001b[');
    expect(stripAnsi(on.bold(on.green('ok')))).toBe('ok');
  });
});

describe('格式化', () => {
  it('formatDuration', () => {
    expect(formatDuration(0)).toBe('0ms');
    expect(formatDuration(850)).toBe('850ms');
    expect(formatDuration(1234)).toBe('1.2s');
    expect(formatDuration(59_999)).toBe('60.0s');
    expect(formatDuration(125_000)).toBe('2m5s');
  });
  it('truncate 按字符(含中文/emoji)截断并加省略号', () => {
    expect(truncate('abcdef', 10)).toBe('abcdef');
    expect(truncate('abcdef', 3)).toBe('abc…');
    expect(truncate('你好世界', 2)).toBe('你好…');
    expect(truncate('a\n  b\tc', 10)).toBe('a b c');
  });
  it('formatCost', () => {
    expect(formatCost(0.00123)).toBe('$0.0012');
    expect(formatCost(1.5)).toBe('$1.5000');
  });
});

describe('工具调用行', () => {
  it('显示工具名与简要入参', () => {
    const s = makeStyle(false);
    expect(toolCallLine('Bash', { command: 'npm   test' }, s)).toBe('▸ Bash(npm test)');
    expect(toolCallLine('Read', { file_path: '/a/b.ts' }, s)).toBe('▸ Read(/a/b.ts)');
    expect(toolCallLine('Foo', {}, s)).toBe('▸ Foo()');
  });
  it('入参过长被截断', () => {
    const s = makeStyle(false);
    expect(stripAnsi(toolCallLine('Bash', { command: 'x'.repeat(200) }, s)).length).toBeLessThan(100);
  });
  it('完成行: 耗时 + 摘要;失败用 ✗', () => {
    const s = makeStyle(false);
    expect(toolResultLine(true, 1234, 'exit 0', s)).toBe('  ✓ 1.2s · exit 0');
    expect(toolResultLine(false, 20, '命令失败', s)).toBe('  ✗ 20ms · 命令失败');
    expect(toolResultLine(true, 20, '', s)).toBe('  ✓ 20ms');
  });
  it('summarizeToolResult: 字符串/块数组、多行显示行数', () => {
    expect(summarizeToolResult('ok')).toBe('ok');
    expect(summarizeToolResult('l1\nl2\nl3')).toBe('l1 … (共 3 行)');
    expect(summarizeToolResult([{ type: 'text', text: 'hello' }, { type: 'image' }])).toBe('hello');
    expect(summarizeToolResult(undefined)).toBe('');
    expect(summarizeToolResult('')).toBe('');
  });
  it('错误行加「错误:」前缀', () => {
    expect(errorLine('boom', makeStyle(false))).toBe('错误: boom');
    expect(errorLine('boom', makeStyle(true))).toContain('\u001b[31m');
  });
});

describe('页脚', () => {
  const base = { model: 'claude-opus-5-5', sessionId: '0123456789abcdef', totalCostUsd: 0.0123 };
  it('完整字段', () => {
    const s = footerLine({ ...base, turnCostUsd: 0.001, contextPct: 12.4 }, makeStyle(false));
    expect(s).toBe('── claude-opus-5-5 · 01234567 · 本轮 $0.0010 · 累计 $0.0123 · 上下文 12% ──');
  });
  it('缺省字段被省略', () => {
    const s = footerLine({ sessionId: 'abcdefghij' }, makeStyle(false));
    expect(s).toBe('── abcdefgh ──');
  });
});
