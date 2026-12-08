// 为什么单独测: `@` 文件引用的候选来自三块纯逻辑 —— 找出光标处的 @片段、模糊排序、目录遍历,
// 外加一个选择状态机。错了在界面上的样子: 输入 @hello 却把深层乱序文件排在最前、node_modules 里的
// 几万个文件把候选淹没、Enter 本该采用候选却把半截提示提交给了模型、选中后 @ 片段没被替换干净。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AtPicker, findAtToken, listFiles, rankFiles } from '../src/filepick.ts';

const chars = (s: string) => Array.from(s);

describe('findAtToken', () => {
  it('光标紧跟在 @片段 后面时给出片段范围与查询串', () => {
    expect(findAtToken(chars('看 @src/ab'), 9)).toEqual({ start: 2, end: 9, query: 'src/ab' });
  });
  it('只有 @ 时查询串为空', () => {
    expect(findAtToken(chars('@'), 1)).toEqual({ start: 0, end: 1, query: '' });
  });
  it('@ 必须在行首或空白后面(邮箱 a@b 不触发)', () => {
    expect(findAtToken(chars('mail a@b'), 8)).toBeNull();
  });
  it('光标不在 @片段 内(已有空格隔开)不触发', () => {
    expect(findAtToken(chars('@abc def'), 8)).toBeNull();
  });
  it('光标在片段中间时,范围延伸到片段结尾(替换整个片段)', () => {
    expect(findAtToken(chars('@abcdef x'), 3)).toEqual({ start: 0, end: 7, query: 'ab' });
  });
  it('换行后的 @ 也算行首', () => {
    expect(findAtToken(chars('第一行\n@x'), 6)).toEqual({ start: 4, end: 6, query: 'x' });
  });
});

describe('rankFiles', () => {
  const files = ['src/h/e/l/l/o.ts', 'src/hello-widget.ts', 'README.md', 'docs/hello.md', 'test/Hello.test.ts', 'package.json'];
  it('不匹配的排除,匹配的按相关度排序: 文件名前缀 > 深层散落字符', () => {
    const r = rankFiles(files, 'hello', 10);
    expect(r).not.toContain('README.md');
    expect(r).not.toContain('package.json');
    expect(r.indexOf('src/hello-widget.ts')).toBeLessThan(r.indexOf('src/h/e/l/l/o.ts'));
    expect(r.indexOf('docs/hello.md')).toBeLessThan(r.indexOf('src/h/e/l/l/o.ts'));
  });
  it('忽略大小写', () => {
    expect(rankFiles(files, 'HELLO', 10)).toContain('test/Hello.test.ts');
  });
  it('同等相关时更短的路径在前,再按字母序(结果稳定)', () => {
    const r = rankFiles(['b/aa.ts', 'a/aa.ts', 'aa.ts'], 'aa', 10);
    expect(r).toEqual(['aa.ts', 'a/aa.ts', 'b/aa.ts']);
  });
  it('空查询: 浅层文件在前,受 limit 限制', () => {
    const r = rankFiles(['a/b/c.ts', 'x.ts', 'a/y.ts'], '', 2);
    expect(r).toEqual(['x.ts', 'a/y.ts']);
  });
  it('limit 生效', () => {
    expect(rankFiles(files, 'e', 3)).toHaveLength(3);
  });
  it('路径片段也能匹配(src/wid)', () => {
    expect(rankFiles(files, 'src/wid', 5)[0]).toBe('src/hello-widget.ts');
  });
});

describe('listFiles', () => {
  const mk = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ucode-fp-'));
    const w = (p: string) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), 'x'); };
    w('a.ts'); w('src/b.ts'); w('src/deep/c.ts'); w('node_modules/pkg/index.js'); w('.git/config'); w('dist/o.js'); w('.hidden'); w('带 空格.md');
    return root;
  };
  it('相对路径(正斜杠)、跳过 node_modules / 点目录 / dist / 点文件 / 含空白的文件名', () => {
    const root = mk();
    expect(listFiles(root).sort()).toEqual(['a.ts', 'src/', 'src/b.ts', 'src/deep/', 'src/deep/c.ts']);
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('超过上限时按层级优先(浅层文件先收)', () => {
    const root = mk();
    const r = listFiles(root, { max: 2 });
    expect(r).toHaveLength(2);
    expect(r).toContain('a.ts');
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('目录不存在返回空数组而不是抛错', () => {
    expect(listFiles('/definitely/not/here')).toEqual([]);
  });
});

describe('AtPicker', () => {
  const files = ['src/hello-widget.ts', 'docs/hello.md', 'README.md'];
  const picker = () => new AtPicker(() => files, 5);
  const key = (name: string, text?: string) => ({ name, text });

  it('光标在 @片段 且有匹配时激活,否则不激活', () => {
    const p = picker();
    p.refresh(chars('看 @hel'), 6);
    expect(p.active).toBe(true);
    expect(p.items).toEqual(rankFiles(files, 'hel', 5));
    expect(p.items).toHaveLength(2);
    p.refresh(chars('看 @zzzz'), 7);
    expect(p.active).toBe(false);
    p.refresh(chars('没有艾特'), 4);
    expect(p.active).toBe(false);
  });
  it('↑↓ 在候选里循环移动,被消费', () => {
    const p = picker();
    p.refresh(chars('@hel'), 4);
    expect(p.handle(key('down'))).toEqual({ consumed: true });
    expect(p.sel).toBe(1);
    p.handle(key('down'));
    expect(p.sel).toBe(0);
    p.handle(key('up'));
    expect(p.sel).toBe(1);
  });
  it('Tab / Enter 采用选中项: 返回要替换的范围与文本(带尾随空格),被消费', () => {
    const p = picker();
    p.refresh(chars('看 @hel'), 6);
    const [first, second] = rankFiles(files, 'hel', 5);
    expect(p.handle(key('tab'))).toEqual({ consumed: true, accept: { start: 2, end: 6, text: `@${first} ` } });
    p.refresh(chars('看 @hel'), 6);
    p.handle(key('down'));
    expect(p.handle(key('enter'))).toEqual({ consumed: true, accept: { start: 2, end: 6, text: `@${second} ` } });
  });
  it('Esc 关闭候选(被消费),文本不变;文本再变化后重新激活', () => {
    const p = picker();
    p.refresh(chars('@hel'), 4);
    expect(p.handle(key('esc'))).toEqual({ consumed: true });
    p.refresh(chars('@hel'), 4);
    expect(p.active).toBe(false);
    p.refresh(chars('@hell'), 5);
    expect(p.active).toBe(true);
  });
  it('未激活时不吞任何键(Enter 照常提交)', () => {
    const p = picker();
    p.refresh(chars('普通文字'), 4);
    for (const k of ['enter', 'tab', 'up', 'down', 'esc']) expect(p.handle(key(k))).toEqual({ consumed: false });
  });
  it('普通字符键不被消费(照常输入,之后由 refresh 重算)', () => {
    const p = picker();
    p.refresh(chars('@h'), 2);
    expect(p.handle(key('char', 'e'))).toEqual({ consumed: false });
    expect(p.handle(key('backspace'))).toEqual({ consumed: false });
  });
  it('候选变化后选中项回到第一项', () => {
    const p = picker();
    p.refresh(chars('@hel'), 4);
    p.handle(key('down'));
    p.refresh(chars('@hell'), 5);
    expect(p.sel).toBe(0);
  });
});
