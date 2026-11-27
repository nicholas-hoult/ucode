// 为什么单独测: 自写输入框要自己解析终端字节流。解析错了在界面上的样子:
// 方向键变成 `^[[A` 字符漏进输入、粘贴多行文本时第一个换行就提交、中文被拆成乱码、Esc 与方向键混淆。
import { describe, expect, it } from 'vitest';
import { KeyParser } from '../src/keys.ts';

const parse = (s: string) => new KeyParser().feed(s);
const names = (s: string) => parse(s).map((k) => (k.name === 'char' ? k.text : k.name));

describe('KeyParser', () => {
  it('普通字符与中文逐个解析', () => {
    expect(names('ab')).toEqual(['a', 'b']);
    expect(names('你好')).toEqual(['你', '好']);
    expect(names('😀')).toEqual(['😀']);
  });
  it('回车、换行、Tab、退格、Esc', () => {
    expect(names('\r')).toEqual(['enter']);
    expect(names('\n')).toEqual(['newline']); // Ctrl+J
    expect(names('\t')).toEqual(['tab']);
    expect(names('\x7f')).toEqual(['backspace']);
    expect(names('\b')).toEqual(['backspace']);
    expect(names('\x1b')).toEqual(['esc']);
  });
  it('方向键 / Home / End / Delete(CSI 与 SS3 两种写法)', () => {
    expect(names('\x1b[A\x1b[B\x1b[C\x1b[D')).toEqual(['up', 'down', 'right', 'left']);
    expect(names('\x1bOA\x1bOD')).toEqual(['up', 'left']);
    expect(names('\x1b[H\x1b[F')).toEqual(['home', 'end']);
    expect(names('\x1b[1~\x1b[4~')).toEqual(['home', 'end']);
    expect(names('\x1b[3~')).toEqual(['delete']);
    expect(names('\x1b[Z')).toEqual(['shifttab']);
  });
  it('Ctrl 与 Alt 组合', () => {
    expect(names('\x03\x04\x01\x05\x0b\x15\x17')).toEqual(['ctrl+c', 'ctrl+d', 'ctrl+a', 'ctrl+e', 'ctrl+k', 'ctrl+u', 'ctrl+w']);
    expect(names('\x1bb\x1bf')).toEqual(['alt+b', 'alt+f']);
    expect(names('\x1b\r')).toEqual(['newline']); // Alt+Enter
    expect(names('\x1b\x7f')).toEqual(['alt+backspace']);
  });
  it('括号粘贴: 内部换行保留,整体是一个 paste 事件', () => {
    const ks = parse('\x1b[200~第一行\n第二行\x1b[201~');
    expect(ks).toEqual([{ name: 'paste', text: '第一行\n第二行' }]);
  });
  it('括号粘贴可以跨多次数据块', () => {
    const p = new KeyParser();
    expect(p.feed('\x1b[200~ab')).toEqual([]);
    expect(p.feed('c\nd')).toEqual([]);
    expect(p.feed('e\x1b[201~x')).toEqual([{ name: 'paste', text: 'abc\nde' }, { name: 'char', text: 'x' }]);
  });
  it('没有括号粘贴标记的终端: 一次到达、中间含换行的多字符数据块按粘贴处理', () => {
    expect(parse('l1\rl2')).toEqual([{ name: 'paste', text: 'l1\nl2' }]);
    expect(parse('l1\r\nl2\r\n')).toEqual([{ name: 'paste', text: 'l1\nl2' }]);
  });
  it('单个回车不是粘贴', () => {
    expect(names('abc\r')).toEqual(['a', 'b', 'c', 'enter']);
  });
  it('未知转义序列被忽略,不漏成字符', () => {
    expect(names('\x1b[99~')).toEqual([]);
    expect(names('\x1b[1;5C')).toEqual(['right']); // Ctrl+→ 当普通右移
  });
});
