// 为什么单独测: Renderer 的 rich 模式把 SDK 消息流变成 Claude Code 风格的终端输出。
// 错了在界面上的样子: 文本块之间没空行、工具结果跑到工具调用上面、Markdown 在流式分片边界处断掉、
// 非 TTY(管道)输出被污染。这里用手造的 SDK 消息驱动,断言输出字符串(关闭颜色与 spinner,保证确定性)。
import { describe, expect, it } from 'vitest';
import { makeStyle, Renderer } from '../src/render.ts';

/** 迷你屏幕: 解释 \r、\n、上移 \e[nA、清到屏尾 \e[J、清行尾 \e[K,返回最终屏幕文本(去掉行尾空白与尾部空行) */
function screen(chunks: string[]): string {
  const rows: string[][] = [[]];
  let r = 0, c = 0;
  const s = chunks.join('');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\u001b') {
      const m = /^\u001b\[(\d*)([A-Za-z])/.exec(s.slice(i));
      if (!m) continue;
      i += m[0].length - 1;
      const n = m[1] === '' ? 1 : Number(m[1]);
      if (m[2] === 'A') r = Math.max(0, r - n);
      else if (m[2] === 'J') { rows[r].length = c; rows.length = r + 1; }
      else if (m[2] === 'K') rows[r].length = c;
      continue;
    }
    if (ch === '\r') { c = 0; continue; }
    if (ch === '\n') { r++; c = 0; rows[r] ??= []; continue; }
    rows[r][c++] = ch;
  }
  return rows.map((x) => x.join('').replace(/\s+$/, '')).join('\n').replace(/\n+$/, '') + '\n';
}

function setup(rich: boolean) {
  const out: string[] = [];
  const err: string[] = [];
  const log: string[] = []; // 两个流按真实先后顺序合并(同一个终端里看到的样子)
  const r = new Renderer(
    { write: (s) => { out.push(s); log.push(s); } },
    { write: (s) => { err.push(s); log.push(s); } },
    { style: makeStyle(false), rich, columns: () => 80 },
  );
  const text = () => screen(log);
  return { r, out, err, text, log };
}

const ev = (event: any) => ({ type: 'stream_event', event, api_message_id: 'm1' }) as any;
const start = () => ev({ type: 'content_block_start', content_block: { type: 'text' } });
const delta = (t: string) => ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
const stop = () => ev({ type: 'content_block_stop' });
const toolUse = (id: string, name: string, input: any) => ({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id, name, input }] } }) as any;
const toolResult = (id: string, content: string, is_error = false) =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } }) as any;
const assistantText = (t: string) => ({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: t }] } }) as any;

describe('Renderer rich 模式', () => {
  it('流式文本: 首行带 ⏺,Markdown 被渲染,分片边界不影响结果', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(start());
    r.handle(delta('你好,**世'));
    r.handle(delta('界**\n- 一\n- 二'));
    r.handle(stop());
    r.handle({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.1 } as any);
    expect(text()).toBe('\n⏺ 你好,世界\n  • 一\n  • 二\n');
  });

  it('没有换行的半行也会实时显示(预览),凑齐一行后被最终渲染覆盖', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(start());
    r.handle(delta('慢速开始'));
    expect(text()).toBe('\n⏺ 慢速开始\n');
    r.handle(delta('了,**粗'));
    expect(text()).toBe('\n⏺ 慢速开始了,**粗\n'); // 未闭合的标记先按原文显示
    r.handle(delta('体**\n'));
    expect(text()).toBe('\n⏺ 慢速开始了,粗体\n');
  });

  it('半行超过终端宽度时折成多行预览,不会留下残影', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(start());
    r.handle(delta('word '.repeat(20))); // 100 字符 + 后面的 end,80 列下需要两行
    r.handle(delta('end'));
    r.handle(delta('\n'));
    const rows = text().trimEnd().split('\n');
    expect(rows).toHaveLength(3); // 空行 + 两行正文
    expect(rows[1].startsWith('⏺ word')).toBe(true);
    expect(rows[2].startsWith('  word')).toBe(true);
    expect(rows[2].endsWith('end')).toBe(true);
  });

  it('文本块与工具块之间空一行,工具结果紧跟在调用下面', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(start()); r.handle(delta('先看看\n')); r.handle(stop());
    r.handle(toolUse('t1', 'Bash', { command: 'ls' }));
    r.handle(toolResult('t1', 'a\nb'));
    r.handle(start()); r.handle(delta('完成')); r.handle(stop());
    r.handle({ type: 'result', subtype: 'success', is_error: false } as any);
    expect(text()).toBe('\n⏺ 先看看\n\n⏺ Bash(ls)\n  ⎿  a … +1 行\n\n⏺ 完成\n');
  });

  it('没有流式事件时(完整 assistant 消息)也按同样格式输出', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(assistantText('直接给出\n第二行'));
    r.handle({ type: 'result', subtype: 'success', is_error: false } as any);
    expect(text()).toBe('\n⏺ 直接给出\n  第二行\n');
  });

  it('Edit 结果带 diff 预览', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(toolUse('t1', 'Edit', { file_path: '/p/a.ts', old_string: 'x', new_string: 'y' }));
    r.handle(toolResult('t1', 'ok'));
    expect(text()).toBe('\n⏺ Edit(/p/a.ts)\n  ⎿  已修改 /p/a.ts (+1 −1)\n    - x\n    + y\n');
  });

  it('工具失败仍显示 ⎿ 行', () => {
    const { r, text } = setup(true);
    r.beginTurn();
    r.handle(toolUse('t1', 'Bash', { command: 'false' }));
    r.handle(toolResult('t1', 'boom', true));
    expect(text()).toBe('\n⏺ Bash(false)\n  ⎿  boom\n');
  });

  it('非 rich 模式保持原有格式(管道 / 脚本依赖)', () => {
    const { r, out, err } = setup(false);
    r.beginTurn();
    r.handle(delta('原样**文本**'));
    r.handle(toolUse('t1', 'Bash', { command: 'ls' }));
    r.handle(toolResult('t1', 'ok'));
    expect(out.join('')).toBe('原样**文本**\n'); // 工具调用前补换行(原有行为)
    expect(err.join('')).toMatch(/^▸ Bash\(ls\)\n  ✓ \d+ms · ok\n$/);
  });
});
