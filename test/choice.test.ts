// 为什么单独测: TtyInteraction.readChoice 是权限菜单的终端粘合层(raw 键 → 选项下标、重绘、擦除)。
// 错了在界面上的样子: 选了之后菜单残留在屏幕上、↑↓ 后重复叠出多份菜单、Esc 被当成「允许」、
// Ctrl+C 没有同时中断本轮、光标被隐藏后没恢复。这里用假的 stdin / stdout 钉住这些行为。
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { TtyInteraction } from '../src/input.ts';
import { menuKey } from '../src/permmenu.ts';
import { makeStyle } from '../src/render.ts';

function setup() {
  const stdin = Object.assign(new EventEmitter(), { setRawMode() {}, resume() {}, pause() {}, isTTY: true });
  const writes: string[] = [];
  const out = Object.assign(new EventEmitter(), { write: (s: string) => { writes.push(s); return true; }, columns: 80, rows: 40 });
  const inter = new TtyInteraction({
    stdin: stdin as never, out: out as never, history: [], idleCtrlC: () => 'hint', hintText: '', style: makeStyle(false),
  });
  const interrupts: string[] = [];
  const end = inter.beginTurn((k) => interrupts.push(k));
  const opts = {
    render: (sel: number) => [`row0 sel=${sel}`, 'row1', 'row2'],
    reduce: (sel: number, key: { name: string; text?: string }) => menuKey(sel, 3, key),
  };
  const press = (s: string) => stdin.emit('data', Buffer.from(s));
  return { inter, opts, press, writes, interrupts, end, all: () => writes.join('') };
}

describe('TtyInteraction.readChoice', () => {
  it('Enter 确认默认项 0;结束后菜单被擦除、光标恢复', async () => {
    const s = setup();
    const p = s.inter.readChoice!(s.opts);
    expect(s.all()).toContain('row0 sel=0');
    expect(s.all()).toContain('\u001b[?25l'); // 隐藏光标
    s.press('\r');
    expect(await p).toBe(0);
    const tail = s.all().slice(s.all().lastIndexOf('\u001b[?25l'));
    expect(tail).toContain('\u001b[2A\u001b[J'); // 3 行菜单: 上移 2 行并清屏
    expect(tail.endsWith('\u001b[?25h')).toBe(true);
    s.end();
  });
  it('↓↓ 后 Enter = 2;每次按键整块重绘', async () => {
    const s = setup();
    const p = s.inter.readChoice!(s.opts);
    s.press('\u001b[B');
    expect(s.all()).toContain('row0 sel=1');
    s.press('\u001b[B');
    s.press('\r');
    expect(await p).toBe(2);
    s.end();
  });
  it('数字键 / y / n 直接选择', async () => {
    const a = setup();
    const pa = a.inter.readChoice!(a.opts);
    a.press('2');
    expect(await pa).toBe(1);
    const b = setup();
    const pb = b.inter.readChoice!(b.opts);
    b.press('n');
    expect(await pb).toBe(3);
  });
  it('Esc 直接拒绝(QUICK_DENY),且不触发本轮的 Esc 中断', async () => {
    const s = setup();
    const p = s.inter.readChoice!(s.opts);
    s.press('\u001b');
    expect(await p).toBe(3);
    expect(s.interrupts).toEqual([]);
    s.end();
  });
  it('Ctrl+C: 菜单取消(null),同时上报 ctrlc 中断', async () => {
    const s = setup();
    const p = s.inter.readChoice!(s.opts);
    s.press('\u0003');
    expect(await p).toBeNull();
    expect(s.interrupts).toEqual(['ctrlc']);
    s.end();
  });
  it('signal 中止: 返回 null 并擦除菜单', async () => {
    const s = setup();
    const ac = new AbortController();
    const p = s.inter.readChoice!(s.opts, ac.signal);
    ac.abort();
    expect(await p).toBeNull();
    expect(s.all().endsWith('\u001b[?25h')).toBe(true);
    s.end();
  });
  it('菜单结束后,后续按键恢复为本轮的 Esc 中断', async () => {
    const s = setup();
    const p = s.inter.readChoice!(s.opts);
    s.press('1');
    await p;
    s.press('\u001b');
    expect(s.interrupts).toEqual(['esc']);
    s.end();
  });
});

describe('TtyInteraction.readText(拒绝时的说明输入)', () => {
  it('输入文字 + Enter 返回文本;一行内重绘,结束后擦掉', async () => {
    const s = setup();
    const p = s.inter.readText!('说明> ');
    s.press('别删');
    s.press('测试');
    s.press('\r');
    expect(await p).toBe('别删测试');
    expect(s.all()).toContain('说明> 别删测试');
    s.end();
  });
  it('Esc 取消返回 null;空内容 Enter 返回空串', async () => {
    const a = setup();
    const pa = a.inter.readText!('说明> ');
    a.press('\u001b');
    expect(await pa).toBeNull();
    const b = setup();
    const pb = b.inter.readText!('说明> ');
    b.press('\r');
    expect(await pb).toBe('');
  });
  it('Ctrl+C 返回 null 并上报中断;signal 中止返回 null', async () => {
    const a = setup();
    const pa = a.inter.readText!('说明> ');
    a.press('\u0003');
    expect(await pa).toBeNull();
    expect(a.interrupts).toEqual(['ctrlc']);
    const b = setup();
    const ac = new AbortController();
    const pb = b.inter.readText!('说明> ', ac.signal);
    ac.abort();
    expect(await pb).toBeNull();
  });
  it('中文光标按显示宽度回到行尾', async () => {
    const s = setup();
    const p = s.inter.readText!('说明> ');
    s.press('你好');
    const last = s.writes[s.writes.length - 1];
    expect(last).toContain('\u001b[2K');
    s.press('\r');
    await p;
  });
});
