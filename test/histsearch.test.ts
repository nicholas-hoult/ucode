// 为什么单独测: Ctrl+R 是一块自己画的面板。错了的样子: 过滤把最近的排到后面、
// 选中行看不出、空历史或过长提示把框撑破、时间显示成 NaN。
import { describe, expect, it } from 'vitest';
import { matchHistory, relTime, renderHistPanel } from '../src/histsearch.ts';
import { displayWidth } from '../src/markdown.ts';
import { makeStyle, stripAnsi } from '../src/render.ts';

const off = makeStyle(false);
const now = 1_700_000_000_000;

describe('matchHistory / relTime', () => {
  const entries = [
    { text: '修一下输入框', at: now - 120_000 },
    { text: 'hello', at: now - 5_000 },
  ];
  it('子串匹配忽略大小写,保持最新在前', () => {
    expect(matchHistory(entries, 'HEL')).toEqual([entries[1]]);
    expect(matchHistory(entries, '')).toEqual(entries);
  });
  it('相对时间', () => {
    expect(relTime(now - 5_000, now)).toBe('5s ago');
    expect(relTime(now - 120_000, now)).toBe('2m ago');
    expect(relTime(undefined, now)).toBe('');
  });
});

describe('renderHistPanel', () => {
  it('有标题、过滤框、选中标记,每行不超过宽度', () => {
    const p = renderHistPanel({
      entries: [{ text: '第一条\n第二行', at: now - 60_000 }, { text: '第二条', at: now - 3_600_000 }],
      sel: 0, query: '', width: 80, now, style: off,
    });
    const text = p.rows.map(stripAnsi).join('\n');
    expect(text).toContain('Search prompts');
    expect(text).toContain('❯');
    expect(text).toContain('1m ago');
    expect(text).toContain('Filter history…');
    expect(text).toContain('第一条');
    for (const l of p.rows) expect(displayWidth(l)).toBeLessThanOrEqual(80);
    expect(p.cursorRow).toBeGreaterThan(0);
  });
  it('过滤后没有匹配时给出空态', () => {
    const p = renderHistPanel({
      entries: [{ text: 'abc', at: now }], sel: 0, query: 'zzz', width: 60, now, style: off,
    });
    expect(p.rows.join('\n')).toContain('没有匹配');
    expect(p.count).toBe(0);
  });
});
