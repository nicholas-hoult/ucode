// 为什么单独测: 终端里的 Markdown 渲染与换行是纯字符串变换,出错的样子是 ——
// 粗体标记 `**` 原样漏出来、代码块里的 `*` 被当成斜体、中文被在半个字处折断、折行后缩进丢失。
// 这些在 UI 上一眼可见,但没法靠肉眼回归,所以用纯函数测。
import { describe, expect, it } from 'vitest';
import { displayWidth, MarkdownStream, renderInline, wrapAnsi } from '../src/markdown.ts';
import { makeStyle, stripAnsi } from '../src/render.ts';

const on = makeStyle(true);
const off = makeStyle(false);

/** 一次喂完整段文本,取全部渲染行(去掉 ANSI) */
function plain(md: string, width = 80, first = '⏺ ', indent = '  '): string[] {
  const s = new MarkdownStream({ style: off, width: () => width, first, indent });
  return [...s.push(md), ...s.flush()];
}

describe('displayWidth', () => {
  it('ASCII 宽 1,中日韩全角宽 2,组合字符与 ANSI 不占宽', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('你好')).toBe(4);
    expect(displayWidth('a你b')).toBe(4);
    expect(displayWidth('\u001b[1mab\u001b[22m')).toBe(2);
    expect(displayWidth('é')).toBe(1);
  });
});

describe('wrapAnsi', () => {
  it('在空格处折行,续行带缩进', () => {
    expect(wrapAnsi('aaa bbb ccc', 7, '- ', '  ')).toEqual(['- aaa', '  bbb', '  ccc']);
  });
  it('每行显示宽度不超过 width', () => {
    const lines = wrapAnsi('the quick brown fox jumps over the lazy dog', 12, '', '');
    for (const l of lines) expect(displayWidth(l)).toBeLessThanOrEqual(12);
    expect(lines.join(' ')).toBe('the quick brown fox jumps over the lazy dog');
  });
  it('中文可在任意字之间折行,且不在字中间断开', () => {
    const lines = wrapAnsi('你好世界你好世界', 8, '', '');
    expect(lines).toEqual(['你好世界', '你好世界']);
  });
  it('超长单词强制断开', () => {
    const lines = wrapAnsi('abcdefghij', 4, '', '');
    expect(lines).toEqual(['abcd', 'efgh', 'ij']);
  });
  it('折行跨越样式区间时,行尾关闭、下一行重新打开(缩进不被着色)', () => {
    const [a, b] = wrapAnsi(on.bold('aaa bbb'), 5, '', '  ');
    expect(stripAnsi(a)).toBe('aaa');
    expect(a.endsWith('\u001b[0m')).toBe(true);
    expect(b.startsWith('  \u001b[1m')).toBe(true);
    expect(stripAnsi(b)).toBe('  bbb');
  });
});

describe('renderInline', () => {
  it('粗体、斜体、行内代码、链接', () => {
    expect(renderInline('a **b** c', off)).toBe('a b c');
    expect(renderInline('a *b* c', off)).toBe('a b c');
    expect(renderInline('a `b` c', off)).toBe('a b c');
    expect(renderInline('see [doc](http://x.y)', off)).toBe('see doc (http://x.y)');
    expect(renderInline('**b**', on)).toBe('\u001b[1mb\u001b[22m');
  });
  it('行内代码内部不再解析 Markdown', () => {
    expect(renderInline('`a **b** *c*`', off)).toBe('a **b** *c*');
  });
  it('标识符里的下划线、孤立的星号不当成斜体', () => {
    expect(renderInline('snake_case_name 和 a * b * c', off)).toBe('snake_case_name 和 a * b * c');
  });
});

describe('MarkdownStream', () => {
  it('首行带圆点前缀,后续行用缩进', () => {
    expect(plain('第一行\n第二行')).toEqual(['⏺ 第一行', '  第二行']);
  });
  it('标题去掉 # 并加粗', () => {
    const s = new MarkdownStream({ style: on, width: () => 80, first: '', indent: '' });
    const out = [...s.push('## 标题\n'), ...s.flush()];
    expect(out[0]).toBe('\u001b[1m标题\u001b[22m');
  });
  it('无序/有序列表: 圆点标记 + 悬挂缩进', () => {
    expect(plain('- 一\n- 二', 80, '', '')).toEqual(['• 一', '• 二']);
    expect(plain('1. 一\n2. 二', 80, '', '')).toEqual(['1. 一', '2. 二']);
    expect(plain('- aaa bbb ccc', 8, '', '')).toEqual(['• aaa', '  bbb', '  ccc']);
  });
  it('嵌套列表保留层级缩进', () => {
    expect(plain('- a\n  - b', 80, '', '')).toEqual(['• a', '  • b']);
  });
  it('代码块: 去掉围栏、缩进两格、内部不做 Markdown 解析、不折行', () => {
    const out = plain('前\n```ts\nconst a = **x**;\n```\n后', 10, '', '');
    expect(out).toEqual(['前', '  const a = **x**;', '后']);
  });
  it('块引用与分隔线', () => {
    expect(plain('> 引用', 80, '', '')).toEqual(['▎ 引用']);
    expect(plain('---', 20, '', '')[0]).toMatch(/^─+$/);
  });
  it('流式: 不完整的行先不输出,凑齐换行才吐出', () => {
    const s = new MarkdownStream({ style: off, width: () => 80, first: '', indent: '' });
    expect(s.push('he')).toEqual([]);
    expect(s.push('llo\nwor')).toEqual(['hello']);
    expect(s.flush()).toEqual(['wor']);
    expect(s.flush()).toEqual([]);
  });
  it('流式: 围栏跨多次 push 仍保持代码块状态', () => {
    const s = new MarkdownStream({ style: off, width: () => 80, first: '', indent: '' });
    const a = s.push('```\n*x*\n');
    const b = s.push('```\n*y*\n');
    expect([...a, ...b]).toEqual(['  *x*', 'y']);
  });
  it('连续空行折叠为一个', () => {
    expect(plain('a\n\n\n\nb', 80, '', '')).toEqual(['a', '', 'b']);
  });
});
