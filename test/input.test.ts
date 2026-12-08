import { describe, expect, it } from 'vitest';
import { InterruptTracker, MultilineAssembler, PromptQueue } from '../src/input.ts';

describe('MultilineAssembler', () => {
  it('单行直接完成', () => {
    const m = new MultilineAssembler();
    expect(m.push('hello')).toEqual({ done: true, text: 'hello' });
  });
  it('行尾 \\ 续行', () => {
    const m = new MultilineAssembler();
    expect(m.push('第一行 \\')).toEqual({ done: false });
    expect(m.continuing).toBe(true);
    expect(m.push('第二行 \\')).toEqual({ done: false });
    expect(m.push('第三行')).toEqual({ done: true, text: '第一行\n第二行\n第三行' });
    expect(m.continuing).toBe(false);
  });
  it('""" 块: 保留内部空行与缩进,不处理斜杠命令', () => {
    const m = new MultilineAssembler();
    expect(m.push('"""')).toEqual({ done: false });
    expect(m.push('/help')).toEqual({ done: false });
    expect(m.push('')).toEqual({ done: false });
    expect(m.push('  缩进')).toEqual({ done: false });
    expect(m.push('"""')).toEqual({ done: true, text: '/help\n\n  缩进' });
  });
  it('同一行内 """ 开头且以 """ 结尾', () => {
    const m = new MultilineAssembler();
    expect(m.push('"""一行"""')).toEqual({ done: true, text: '一行' });
  });
  it('EOF 时 flush 未结束的内容', () => {
    const m = new MultilineAssembler();
    m.push('"""'); m.push('abc');
    expect(m.flush()).toBe('abc');
    expect(m.flush()).toBeUndefined();
  });
  it('双反斜杠结尾不算续行(转义)', () => {
    const m = new MultilineAssembler();
    expect(m.push('路径 C:\\\\')).toEqual({ done: true, text: '路径 C:\\\\' });
  });
});

describe('InterruptTracker(Ctrl+C 语义)', () => {
  it('轮运行中: 第一次中断,2 秒内第二次退出', () => {
    const t = new InterruptTracker(2000);
    expect(t.ctrlC({ busy: true, now: 1000 })).toBe('interrupt');
    expect(t.ctrlC({ busy: true, now: 2500 })).toBe('exit');
  });
  it('超过窗口则重新计数', () => {
    const t = new InterruptTracker(2000);
    expect(t.ctrlC({ busy: true, now: 0 })).toBe('interrupt');
    expect(t.ctrlC({ busy: true, now: 5000 })).toBe('interrupt');
  });
  it('空闲: 有输入则清空;空行第一次提示,第二次退出', () => {
    const t = new InterruptTracker(2000);
    expect(t.ctrlC({ busy: false, hasInput: true, now: 0 })).toBe('clear');
    expect(t.ctrlC({ busy: false, hasInput: false, now: 100 })).toBe('hint');
    expect(t.ctrlC({ busy: false, hasInput: false, now: 900 })).toBe('exit');
  });
  it('Esc 只中断,不参与退出计数', () => {
    const t = new InterruptTracker(2000);
    expect(t.esc({ busy: true })).toBe('interrupt');
    expect(t.esc({ busy: false })).toBe('none');
    expect(t.ctrlC({ busy: true, now: 10 })).toBe('interrupt');
  });
});

describe('PromptQueue', () => {
  it('回车收成一条;没回车的草稿在取出时也算一条;退格按字符', () => {
    const q = new PromptQueue();
    q.addText('你');
    q.addText('好');
    q.backspace();
    expect(q.commit()).toBe('你');
    q.addText('下一');
    expect(q.drain()).toEqual(['你', '下一']);
    expect(q.drain()).toEqual([]);
  });
  it('空回车不产生条目', () => {
    const q = new PromptQueue();
    expect(q.commit()).toBeNull();
    expect(q.drain()).toEqual([]);
  });
});
