// 为什么单独测: 输入框的布局(折行、光标定位)全靠显示宽度计算。出错的样子:
// 中文处右边框错位、光标停在错误的列(输入时字符「跳」位置)、长文本撑破边框、多行输入把屏幕顶出去。
import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/markdown.ts';
import { layoutText, renderBox } from '../src/inputbox.ts';
import { makeStyle } from '../src/render.ts';

const off = makeStyle(false);
const cps = (s: string) => Array.from(s);

describe('layoutText', () => {
  it('单行: 首行带提示符,光标在末尾', () => {
    const l = layoutText(cps('abc'), 3, 20);
    expect(l.rows).toEqual(['❯ abc']);
    expect(l.cursor).toEqual({ row: 0, col: 5 });
  });
  it('空输入: 只有提示符,光标在提示符后', () => {
    const l = layoutText([], 0, 20);
    expect(l.rows).toEqual(['❯ ']);
    expect(l.cursor).toEqual({ row: 0, col: 2 });
  });
  it('中文按宽度 2 计算光标列', () => {
    const l = layoutText(cps('你好'), 2, 20);
    expect(l.cursor).toEqual({ row: 0, col: 6 });
    expect(layoutText(cps('你好'), 1, 20).cursor).toEqual({ row: 0, col: 4 });
  });
  it('换行符: 新行用两格缩进代替提示符', () => {
    const l = layoutText(cps('a\nb'), 3, 20);
    expect(l.rows).toEqual(['❯ a', '  b']);
    expect(l.cursor).toEqual({ row: 1, col: 3 });
  });
  it('超宽自动折行,每行不超过内宽;光标跟随', () => {
    const l = layoutText(cps('abcdefghij'), 10, 8); // 内容区 8 - 2 = 6 列
    expect(l.rows).toEqual(['❯ abcdef', '  ghij']);
    for (const r of l.rows) expect(displayWidth(r)).toBeLessThanOrEqual(8);
    expect(l.cursor).toEqual({ row: 1, col: 6 });
  });
  it('中文折行不会把一个字拆开', () => {
    const l = layoutText(cps('你好世界'), 4, 7); // 内容区 5 列,放两个字(4 列)
    expect(l.rows).toEqual(['❯ 你好', '  世界']);
  });
  it('光标在中间', () => {
    expect(layoutText(cps('abcd'), 2, 20).cursor).toEqual({ row: 0, col: 4 });
  });
});

describe('renderBox', () => {
  it('上下两条通栏横线夹着 ❯ 文本,下面是提示', () => {
    const b = renderBox({ chars: cps('你好 hi'), cursor: 5, width: 30, style: off, hint: '? for shortcuts' });
    expect(b.rows[0]).toBe('─'.repeat(30));
    expect(b.rows[1]).toBe('❯ 你好 hi');
    expect(b.rows[2]).toBe('─'.repeat(30));
    expect(b.rows[3]).toBe('  ? for shortcuts');
    expect(b.cursorRow).toBe(1);
    expect(b.cursorCol).toBe(displayWidth('❯ 你好 hi'));
  });
  it('空输入: 光标在 ❯ 后,占位不占光标', () => {
    const b = renderBox({ chars: [], cursor: 0, width: 30, style: off, hint: 'h', placeholder: 'Try "fix lint errors"' });
    expect(b.rows[1]).toBe('❯ Try "fix lint errors"');
    expect(b.cursorCol).toBe(2);
  });
  it('右上角状态右对齐', () => {
    const b = renderBox({ chars: [], cursor: 0, width: 20, style: off, hint: 'h', statusRight: '● 默认' });
    expect(b.rows[0]).toBe(' '.repeat(20 - displayWidth('● 默认')) + '● 默认');
    expect(b.cursorRow).toBe(2);
  });
  it('多行输入框增高;超过上限只显示光标附近的窗口', () => {
    const text = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const chars = cps(text);
    const b = renderBox({ chars, cursor: chars.length, width: 30, style: off, hint: 'h', maxRows: 5 });
    expect(b.rows).toHaveLength(1 + 5 + 1 + 1);
    expect(b.rows[5]).toContain('l19');
    expect(b.cursorRow).toBe(5);
    const top = renderBox({ chars, cursor: 0, width: 30, style: off, hint: 'h', maxRows: 5 });
    expect(top.rows[1]).toContain('❯ l0');
    expect(top.cursorRow).toBe(1);
  });
});

describe('renderBox: 候选在输入区上方', () => {
  const base = { chars: Array.from('看 @he'), cursor: 5, width: 40, style: makeStyle(false), hint: '提示' };
  it('@ 菜单每项 + 路径,画在横线上面,光标下移同样的行数', () => {
    const plain = renderBox(base);
    const withList = renderBox({ ...base, menu: { rows: [{ label: 'a/b.ts' }, { label: 'c.md' }], sel: 1, kind: 'plus' } });
    expect(withList.rows[0]).toBe('    + a/b.ts');
    expect(withList.rows[1]).toBe('  ❯ + c.md');
    expect(withList.rows[2]).toBe('─'.repeat(40));
    expect(withList.cursorRow).toBe(plain.cursorRow + 2);
    expect(withList.cursorCol).toBe(plain.cursorCol);
  });
  it('斜杠菜单选中行以 ❯ 开头,命令名占固定列', () => {
    const r = renderBox({
      ...base,
      menu: { rows: [{ label: '/help', extra: '显示本帮助' }, { label: '/cost', extra: '花费' }], sel: 0, kind: 'slash' },
    });
    expect(r.rows[0].startsWith('  ❯ /help')).toBe(true);
    expect(r.rows[0]).toContain('显示本帮助');
    expect(r.rows[1].startsWith('    /cost')).toBe(true);
  });
  it('列表行超宽时按显示宽度截断', () => {
    const r = renderBox({ ...base, width: 24, menu: { rows: [{ label: 'x'.repeat(100) }], sel: 0, kind: 'plus' } });
    for (const l of r.rows) expect(displayWidth(l)).toBeLessThanOrEqual(24);
  });
});
