// 为什么单独测: 权限菜单(编号选项 + ↑↓ + 内嵌 diff)的渲染与按键归约是纯逻辑。
// 错了在界面上的样子: 选中项标记错位、框线被中文撑歪、Edit 的 diff 红绿反了或撑爆屏幕、
// 数字/Esc 键没映射到正确选项(Esc 误选成「允许」是安全问题,必须有测试钉住)。
import { describe, expect, it } from 'vitest';
import { displayWidth } from '../src/markdown.ts';
import { menuKey, permissionOptions, QUICK_DENY, renderPermissionMenu } from '../src/permmenu.ts';
import { makeStyle, stripAnsi } from '../src/render.ts';

const off = makeStyle(false);
const on = makeStyle(true);

const render = (toolName: string, input: Record<string, unknown>, selected = 0, width = 60, maxContent = 20) =>
  renderPermissionMenu({ toolName, input, selected, width, maxContent, style: off });

describe('permissionOptions', () => {
  it('三个选项,「总是」带工具名', () => {
    expect(permissionOptions('Bash')).toEqual(['允许', '允许,本会话内不再询问 Bash', '拒绝,并告诉 Claude 怎么改']);
  });
});

describe('renderPermissionMenu', () => {
  it('圆角框;每行显示宽度一致(含中文、含 diff)', () => {
    const rows = render('Edit', { file_path: '/p/文件.ts', old_string: '旧内容', new_string: '新内容\nline2' });
    const box = rows.slice(0, -1); // 最后一行是框外提示
    expect(box[0].startsWith('╭')).toBe(true);
    expect(box[box.length - 1].startsWith('╰')).toBe(true);
    const w = displayWidth(box[0]);
    for (const l of box) expect(displayWidth(l)).toBe(w);
    expect(w).toBeLessThanOrEqual(60);
  });
  it('选中项用 ❯ 标记,其余用空格对齐', () => {
    const rows = render('Bash', { command: 'ls' }, 1).map(stripAnsi);
    expect(rows.find((l) => l.includes('1. 允许'))).toContain('  1. 允许');
    expect(rows.find((l) => l.includes('2. '))).toContain('❯ 2. 允许,本会话内不再询问 Bash');
    expect(rows.find((l) => l.includes('3. 拒绝'))).toContain('  3. 拒绝,并告诉 Claude 怎么改');
  });
  it('Bash: 标题 + 完整命令 + 说明', () => {
    const text = render('Bash', { command: 'npm test', description: '跑测试' }).join('\n');
    expect(text).toContain('Bash 命令');
    expect(text).toContain('npm test');
    expect(text).toContain('跑测试');
  });
  it('Bash: 长命令按框宽折行而不是截断', () => {
    const cmd = 'echo ' + 'x'.repeat(100);
    const rows = render('Bash', { command: cmd }, 0, 40);
    expect(rows.map(stripAnsi).join('').replace(/[│ ]/g, '')).toContain('x'.repeat(100));
    for (const l of rows.slice(0, -1)) expect(displayWidth(l)).toBeLessThanOrEqual(40);
  });
  it('Edit: 路径、+/− 行数与红绿 diff 内嵌在框里', () => {
    const rows = renderPermissionMenu({
      toolName: 'Edit', input: { file_path: '/p/a.ts', old_string: 'x', new_string: 'y\nz' },
      selected: 0, width: 60, maxContent: 20, style: on,
    });
    const plain = rows.map(stripAnsi).join('\n');
    expect(plain).toContain('修改文件');
    expect(plain).toContain('/p/a.ts');
    expect(plain).toContain('+2 −1');
    const minus = rows.find((l) => stripAnsi(l).includes('- x'))!;
    const plus = rows.find((l) => stripAnsi(l).includes('+ y'))!;
    expect(minus).toContain('\u001b[31m');
    expect(plus).toContain('\u001b[32m');
  });
  it('Write: 路径、行数与前几行预览', () => {
    const plain = render('Write', { file_path: '/p/n.ts', content: 'a\nb\nc' }).map(stripAnsi).join('\n');
    expect(plain).toContain('写入文件');
    expect(plain).toContain('3 行');
    expect(plain).toContain('+ a');
  });
  it('内容超过 maxContent 时折叠并写明还有多少行,总高度有上限', () => {
    const many = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n');
    const rows = render('Write', { file_path: '/f', content: many }, 0, 60, 8);
    expect(rows.map(stripAnsi).join('\n')).toMatch(/还有 \d+ 行/);
    expect(rows.length).toBeLessThanOrEqual(8 + 10);
  });
  it('其他工具回退到入参摘要', () => {
    const plain = render('WebFetch2', { url: 'http://x.y' }).map(stripAnsi).join('\n');
    expect(plain).toContain('WebFetch2');
    expect(plain).toContain('http://x.y');
  });
  it('框外有操作提示', () => {
    const last = stripAnsi(render('Bash', { command: 'ls' }).at(-1)!);
    expect(last).toContain('↑↓');
    expect(last).toContain('Esc 直接拒绝');
  });
});

describe('menuKey', () => {
  const k = (sel: number, name: string, text?: string) => menuKey(sel, 3, { name, text });
  it('上下移动并首尾循环', () => {
    expect(k(0, 'down')).toEqual({ sel: 1 });
    expect(k(2, 'down')).toEqual({ sel: 0 });
    expect(k(0, 'up')).toEqual({ sel: 2 });
    expect(k(2, 'up')).toEqual({ sel: 1 });
  });
  it('Enter 确认当前项', () => {
    expect(k(1, 'enter')).toEqual({ sel: 1, pick: 1 });
  });
  it('数字键直接选择;超出范围忽略', () => {
    expect(k(0, 'char', '3')).toEqual({ sel: 2, pick: 2 });
    expect(k(2, 'char', '1')).toEqual({ sel: 0, pick: 0 });
    expect(k(1, 'char', '9')).toEqual({ sel: 1 });
  });
  it('y / a 保留为快捷键;n 是「直接拒绝」(不追问说明)', () => {
    expect(k(0, 'char', 'y').pick).toBe(0);
    expect(k(0, 'char', 'a').pick).toBe(1);
    expect(k(0, 'char', 'n').pick).toBe(QUICK_DENY);
    expect(k(0, 'char', 'N').pick).toBe(QUICK_DENY);
  });
  it('Esc 一定是直接拒绝,不是允许', () => {
    expect(k(0, 'esc').pick).toBe(QUICK_DENY);
    expect(QUICK_DENY).toBe(3);
  });
  it('选「拒绝并说明」(3 / 停在第 3 项按 Enter)返回 2,由上层去追问说明', () => {
    expect(k(0, 'char', '3').pick).toBe(2);
    expect(k(2, 'enter').pick).toBe(2);
  });
  it('其他键(括号粘贴、Tab、字母)不产生选择', () => {
    expect(k(1, 'paste', 'y')).toEqual({ sel: 1 });
    expect(k(1, 'tab')).toEqual({ sel: 1 });
    expect(k(1, 'char', 'z')).toEqual({ sel: 1 });
  });
});
