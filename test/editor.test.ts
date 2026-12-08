// 为什么单独测: 输入框的编辑逻辑(光标、历史、多行、补全)全是状态机。出错的样子:
// 中文退格删半个字、↑ 取回历史后草稿丢了、行尾 `\` 回车没变成换行而是直接提交、Tab 补全吞字。
import { describe, expect, it } from 'vitest';
import { completeLine } from '../src/commands.ts';
import { LineEditor } from '../src/editor.ts';
import type { Key } from '../src/keys.ts';

const k = (name: string, text?: string): Key => (text === undefined ? { name } : { name, text });
const ch = (t: string): Key => ({ name: 'char', text: t });

function make(history: string[] = []) {
  const ed = new LineEditor({ history, complete: completeLine });
  const type = (s: string) => { for (const c of s) ed.handle(ch(c)); };
  const press = (...names: string[]) => names.map((n) => ed.handle(k(n)));
  return { ed, type, press };
}

describe('基本编辑', () => {
  it('输入、退格(按字符,中文不残留)、光标移动后插入', () => {
    const { ed, type, press } = make();
    type('你好ab');
    press('backspace', 'backspace', 'backspace');
    expect(ed.text).toBe('你');
    type('X');
    press('left');
    type('Y');
    expect(ed.text).toBe('你YX');
  });
  it('Home / End / Ctrl+A / Ctrl+E / Delete', () => {
    const { ed, type, press } = make();
    type('abc');
    press('home'); type('1');
    press('end'); type('2');
    expect(ed.text).toBe('1abc2');
    press('ctrl+a', 'delete');
    expect(ed.text).toBe('abc2');
    press('ctrl+e', 'backspace');
    expect(ed.text).toBe('abc');
  });
  it('Ctrl+K 删到行尾、Ctrl+U 删到行首、Ctrl+W 删前一个词', () => {
    const { ed, type, press } = make();
    type('foo bar baz');
    press('ctrl+w');
    expect(ed.text).toBe('foo bar ');
    press('left', 'left', 'left');
    press('ctrl+k');
    expect(ed.text).toBe('foo b');
    press('ctrl+u');
    expect(ed.text).toBe('');
  });
  it('Alt+B / Alt+F 按词移动', () => {
    const { ed, type, press } = make();
    type('aa bb cc');
    press('alt+b', 'alt+b'); type('|');
    expect(ed.text).toBe('aa |bb cc');
    press('alt+f'); type('!');
    expect(ed.text).toBe('aa |bb! cc');
  });
});

describe('提交与多行', () => {
  it('Enter 提交', () => {
    const { ed, type } = make();
    type('hi');
    expect(ed.handle(k('enter'))).toEqual({ type: 'submit', text: 'hi' });
  });
  it('行尾反斜杠 + Enter 变成换行而不是提交', () => {
    const { ed, type, press } = make();
    type('a\\');
    expect(press('enter')[0]).toEqual({ type: 'none' });
    expect(ed.text).toBe('a\n');
    type('b');
    expect(ed.handle(k('enter'))).toEqual({ type: 'submit', text: 'a\nb' });
  });
  it('两个反斜杠是转义的反斜杠,直接提交', () => {
    const { ed, type } = make();
    type('a\\\\');
    expect(ed.handle(k('enter'))).toEqual({ type: 'submit', text: 'a\\\\' });
  });
  it('Alt+Enter / Ctrl+J(newline)插入换行', () => {
    const { ed, type, press } = make();
    type('a'); press('newline'); type('b');
    expect(ed.text).toBe('a\nb');
  });
  it('多行里 ↑ ↓ 在行间移动并保持列,不触发历史', () => {
    const { ed, type, press } = make(['旧']);
    type('abcd'); press('newline'); type('xy');
    press('up'); type('!');
    expect(ed.text).toBe('ab!cd\nxy');
    press('down'); type('?');
    expect(ed.text).toBe('ab!cd\nxy?');
  });
  it('粘贴: 统一换行符,去掉控制字符,Tab 变空格', () => {
    const { ed } = make();
    ed.handle({ name: 'paste', text: 'a\r\nb\tc\x07' });
    expect(ed.text).toBe('a\nb  c'); // Tab → 2 个空格
  });
});

describe('历史', () => {
  it('↑ 取回最新一条,↓ 回到草稿', () => {
    const { ed, type, press } = make(['最新', '更早']);
    type('草稿');
    press('up');
    expect(ed.text).toBe('最新');
    press('up');
    expect(ed.text).toBe('更早');
    press('up');
    expect(ed.text).toBe('更早'); // 到头不动
    press('down', 'down');
    expect(ed.text).toBe('草稿');
  });
  it('取回历史后光标在末尾,可继续编辑', () => {
    const { ed, type, press } = make(['abc']);
    press('up'); type('d');
    expect(ed.text).toBe('abcd');
  });
});

describe('Ctrl+D / Ctrl+C / Esc', () => {
  it('Ctrl+D 空输入 = 结束;有内容 = 删除光标处字符', () => {
    const a = make();
    expect(a.ed.handle(k('ctrl+d'))).toEqual({ type: 'eof' });
    const b = make(); b.type('ab'); b.press('left');
    expect(b.ed.handle(k('ctrl+d'))).toEqual({ type: 'none' });
    expect(b.ed.text).toBe('a');
  });
  it('Ctrl+C 交给调用方决定(返回 interrupt),不改文本', () => {
    const { ed, type } = make();
    type('x');
    expect(ed.handle(k('ctrl+c'))).toEqual({ type: 'interrupt' });
    expect(ed.text).toBe('x');
  });
  it('clear 清空输入', () => {
    const { ed, type } = make();
    type('x'); ed.clear();
    expect(ed.text).toBe('');
  });
  it('Esc 返回 escape 事件', () => {
    expect(make().ed.handle(k('esc'))).toEqual({ type: 'escape' });
  });
});

describe('Tab 补全', () => {
  it('唯一匹配: 补全整条命令', () => {
    const { ed, type, press } = make();
    type('/he'); press('tab');
    expect(ed.text).toBe('/help');
  });
  it('多个匹配: 补到公共前缀并给出候选,下一次按键后候选消失', () => {
    const { ed, type, press } = make();
    type('/c'); press('tab');
    expect(ed.text).toBe('/c');
    expect(ed.candidates).toEqual(['/clear', '/compact', '/cost']);
    type('o');
    expect(ed.candidates).toEqual([]);
  });
  it('不是命令时 Tab 不改文本', () => {
    const { ed, type, press } = make();
    type('hello'); press('tab');
    expect(ed.text).toBe('hello');
  });
});

describe('长粘贴折叠', () => {
  it('三行及以下原样插入;更长的收成占位符,提交时展开成原文', () => {
    const ed = new LineEditor({ history: [], complete: () => [[], ''] });
    ed.handle({ name: 'paste', text: 'a\nb' });
    expect(ed.text).toBe('a\nb');
    const long = ['l0', 'l1', 'l2', 'l3'].join('\n');
    ed.handle({ name: 'paste', text: long });
    expect(ed.text).toContain('[Pasted text #1 +4 lines]');
    expect(ed.text).not.toContain('l3');
    expect(ed.handle({ name: 'enter' })).toEqual({ type: 'submit', text: `a\nb${long}` });
  });
});

describe('LineEditor.replaceRange(@ 候选采用)', () => {
  it('替换一段并把光标放在新文本之后,按码点计', () => {
    const ed = new LineEditor({ history: [], complete: () => [[], ''] });
    for (const c of Array.from('看 @he')) ed.handle({ name: 'char', text: c });
    ed.replaceRange(2, 5, '@src/你好.ts ');
    expect(ed.text).toBe('看 @src/你好.ts ');
    expect(ed.cursor).toBe(Array.from('看 @src/你好.ts ').length);
  });
});
