// 为什么单独测: 输入框的布局(折行、光标定位)全靠显示宽度计算。出错的样子:
// 中文处右边框错位、光标停在错误的列(输入时字符「跳」位置)、长文本撑破边框、多行输入把屏幕顶出去。
import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/markdown.ts';
import { layoutText, renderBox } from '../src/inputbox.ts';
import { makeStyle, stripAnsi } from '../src/render.ts';

const off = makeStyle(false);
const cps = (s: string) => Array.from(s);

describe('layoutText', () => {
  it('单行: 首行带提示符,光标在末尾', () => {
    const l = layoutText(cps('abc'), 3, 20);
    expect(l.rows).toEqual(['> abc']);
    expect(l.cursor).toEqual({ row: 0, col: 5 });
  });
  it('空输入: 只有提示符,光标在提示符后', () => {
    const l = layoutText([], 0, 20);
    expect(l.rows).toEqual(['> ']);
    expect(l.cursor).toEqual({ row: 0, col: 2 });
  });
  it('中文按宽度 2 计算光标列', () => {
    const l = layoutText(cps('你好'), 2, 20);
    expect(l.cursor).toEqual({ row: 0, col: 6 });
    expect(layoutText(cps('你好'), 1, 20).cursor).toEqual({ row: 0, col: 4 });
  });
  it('换行符: 新行用两格缩进代替提示符', () => {
    const l = layoutText(cps('a\nb'), 3, 20);
    expect(l.rows).toEqual(['> a', '  b']);
    expect(l.cursor).toEqual({ row: 1, col: 3 });
  });
  it('超宽自动折行,每行不超过内宽;光标跟随', () => {
    const l = layoutText(cps('abcdefghij'), 10, 8); // 内容区 8 - 2 = 6 列
    expect(l.rows).toEqual(['> abcdef', '  ghij']);
    for (const r of l.rows) expect(displayWidth(r)).toBeLessThanOrEqual(8);
    expect(l.cursor).toEqual({ row: 1, col: 6 });
  });
  it('中文折行不会把一个字拆开', () => {
    const l = layoutText(cps('你好世界'), 4, 7); // 内容区 5 列,放两个字(4 列)
    expect(l.rows).toEqual(['> 你好', '  世界']);
  });
  it('光标在中间', () => {
    expect(layoutText(cps('abcd'), 2, 20).cursor).toEqual({ row: 0, col: 4 });
  });
});

describe('renderBox', () => {
  it('圆角边框,所有行显示宽度一致,含提示行', () => {
    const b = renderBox({ chars: cps('你好 hi'), cursor: 5, width: 30, style: off, hint: '? 提示' });
    expect(b.rows[0].startsWith('╭')).toBe(true);
    expect(b.rows[0].endsWith('╮')).toBe(true);
    expect(b.rows[2].startsWith('╰')).toBe(true);
    expect(b.rows[3]).toBe('  ? 提示');
    for (const r of b.rows.slice(0, 3)) expect(displayWidth(stripAnsi(r))).toBe(30);
    expect(b.rows[1]).toBe('│ > 你好 hi' + ' '.repeat(30 - displayWidth('│ > 你好 hi') - 1) + '│');
  });
  it('光标屏幕坐标 = 边框偏移 + 文本布局', () => {
    const b = renderBox({ chars: cps('ab'), cursor: 2, width: 30, style: off, hint: '' });
    expect(b.cursorRow).toBe(1);
    expect(b.cursorCol).toBe(2 + 2 + 2); // `│ ` + `> ` + 两个字符
  });
  it('多行输入框增高;超过上限只显示光标附近的窗口', () => {
    const text = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const chars = cps(text);
    const b = renderBox({ chars, cursor: chars.length, width: 30, style: off, hint: 'h', maxRows: 5 });
    expect(b.rows).toHaveLength(1 + 5 + 1 + 1);
    expect(b.rows[5]).toContain('l19');
    expect(b.cursorRow).toBe(5);
    const top = renderBox({ chars, cursor: 0, width: 30, style: off, hint: 'h', maxRows: 5 });
    expect(top.rows[1]).toContain('> l0');
    expect(top.cursorRow).toBe(1);
  });
});

describe('renderBox: 候选列表(@ 文件引用)', () => {
  const base = { chars: Array.from('看 @he'), cursor: 5, width: 40, style: makeStyle(false), hint: '提示' };
  it('有 list 时取代提示行,选中项带 ❯,光标坐标不变', () => {
    const plain = renderBox(base);
    const withList = renderBox({ ...base, list: { items: ['a/b.ts', 'c.md'], sel: 1 } });
    expect(withList.rows.slice(0, plain.rows.length - 1)).toEqual(plain.rows.slice(0, -1));
    expect(withList.rows.slice(plain.rows.length - 1)).toEqual(['    a/b.ts', '  ❯ c.md']);
    expect(withList.cursorRow).toBe(plain.cursorRow);
    expect(withList.cursorCol).toBe(plain.cursorCol);
  });
  it('列表行超宽时按显示宽度截断', () => {
    const r = renderBox({ ...base, width: 24, list: { items: ['x'.repeat(100)], sel: 0 } });
    for (const l of r.rows) expect(displayWidth(l)).toBeLessThanOrEqual(24);
  });
});
