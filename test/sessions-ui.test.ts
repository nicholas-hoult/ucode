import { describe, expect, it } from 'vitest';
import { computeMarks, formatGrouped, groupSessions, relativeTime, shortenHome, type SessionRow } from '../src/sessions.ts';
import { makeStyle } from '../src/render.ts';

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const row = (id: string, cwd: string | undefined, ageSecs: number, summary = 's'): SessionRow =>
  ({ sessionId: id, cwd, lastModified: NOW - ageSecs * 1000, summary });

describe('relativeTime', () => {
  it.each([
    [0, '刚刚'], [30, '刚刚'], [90, '1 分钟前'], [3 * 3600 + 5, '3 小时前'],
    [26 * 3600, '1 天前'], [5 * 86400, '5 天前'], [40 * 86400, '1 个月前'], [400 * 86400, '1 年前'],
  ])('%i 秒 → %s', (secs, text) => expect(relativeTime(NOW - secs * 1000, NOW)).toBe(text));
  it('未来时间按刚刚', () => expect(relativeTime(NOW + 5000, NOW)).toBe('刚刚'));
});

describe('shortenHome', () => {
  it('home 下的路径缩写为 ~', () => {
    expect(shortenHome('/Users/a/proj/x', '/Users/a')).toBe('~/proj/x');
    expect(shortenHome('/Users/a', '/Users/a')).toBe('~');
  });
  it('不是 home 前缀(含同名前缀目录)则保持原样', () => {
    expect(shortenHome('/Users/ab/x', '/Users/a')).toBe('/Users/ab/x');
    expect(shortenHome('/tmp/x', '/Users/a')).toBe('/tmp/x');
  });
});

describe('groupSessions', () => {
  const rows = [
    row('a', '/p/one', 100), row('b', '/p/two', 10), row('c', '/p/cur', 5000),
    row('d', '/p/one', 50), row('e', undefined, 1),
  ];
  it('当前 cwd 的组排最前;其余按最近会话时间倒序;组内倒序', () => {
    const g = groupSessions(rows, '/p/cur');
    expect(g.map((x) => x.dir)).toEqual(['/p/cur', undefined, '/p/two', '/p/one']);
    expect(g[3].rows.map((r) => r.sessionId)).toEqual(['d', 'a']);
  });
  it('当前 cwd 没有会话时不会凭空多出空组', () => {
    expect(groupSessions(rows, '/nowhere').map((x) => x.dir)).not.toContain('/nowhere');
  });
  it('空输入', () => expect(groupSessions([], '/p')).toEqual([]));
});

describe('formatGrouped', () => {
  const s = makeStyle(false);
  it('标题相对 home、显示相对时间、摘要、标记、当前目录标注', () => {
    const rows = [row('id-a', '/Users/me/proj', 3 * 3600, '修复登录'), row('id-b', '/Users/me/other', 60, '写文档')];
    const out = formatGrouped(groupSessions(rows, '/Users/me/proj'), {
      now: NOW, home: '/Users/me', style: s, cwd: '/Users/me/proj', marks: (r) => (r.sessionId === 'id-b' ? ['占用中'] : []),
    });
    const lines = out.split('\n');
    expect(lines[0]).toBe('~/proj  (当前目录)');
    expect(lines[1]).toContain('id-a');
    expect(lines[1]).toContain('3 小时前');
    expect(lines[1]).toContain('修复登录');
    expect(out).toContain('~/other');
    expect(out).toMatch(/id-b.*1 分钟前.*写文档.*\[占用中\]/);
  });
  it('numbered 模式给出连续编号', () => {
    const rows = [row('x1', '/a', 10), row('x2', '/b', 20), row('x3', '/a', 5)];
    const out = formatGrouped(groupSessions(rows, '/a'), { now: NOW, home: '/h', style: s, cwd: '/a', numbered: true });
    expect(out).toMatch(/\[1\] x3/);
    expect(out).toMatch(/\[2\] x1/);
    expect(out).toMatch(/\[3\] x2/);
  });
  it('无会话', () => expect(formatGrouped([], { now: NOW, home: '/h', style: s, cwd: '/a' })).toContain('没有会话'));
});

describe('computeMarks', () => {
  const base = { now: NOW, windowSecs: 15, locked: false, isCurrent: false };
  it('无标记', () => expect(computeMarks({ ...base, lastModified: NOW - 600_000 })).toEqual([]));
  it('锁被存活进程占用', () => expect(computeMarks({ ...base, locked: true, lastModified: NOW - 600_000 })).toEqual(['占用中']));
  it('mtime 在窗口内且不是 ucode 自己写的 → 他处使用', () => {
    expect(computeMarks({ ...base, lastModified: NOW - 3000 })).toEqual(['可能正被其他程序使用']);
  });
  it('窗口内但是 ucode 自己上次写的 → 不标记', () => {
    expect(computeMarks({ ...base, lastModified: NOW - 3000, ownLastSeenMtimeMs: NOW - 3000 })).toEqual([]);
  });
  it('当前会话标记为「当前」', () => expect(computeMarks({ ...base, isCurrent: true, lastModified: NOW - 600_000 })).toEqual(['当前']));
});
