// 假 Messages API 服务(兼容 SSE),仅供测试使用,不会访问外网。
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockRequest {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export interface MockServer {
  url: string;
  requests: MockRequest[];
  /** 强制返回某个 HTTP 错误码(null 恢复正常) */
  forceStatus: number | null;
  close(): Promise<void>;
}

function lastUserText(body: any): string {
  const msgs: any[] = body?.messages ?? [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      const t = m.content.filter((b: any) => b.type === 'text' && !String(b.text).startsWith('<system-reminder>')).map((b: any) => b.text).join('\n');
      if (t) return t;
    }
  }
  return '';
}

function hasToolResult(body: any): boolean {
  const msgs: any[] = body?.messages ?? [];
  const last = msgs[msgs.length - 1];
  return !!last && Array.isArray(last.content) && last.content.some((b: any) => b.type === 'tool_result');
}

function sse(res: http.ServerResponse, ev: string, data: unknown) {
  res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function startMockServer(): Promise<MockServer> {
  const state: MockServer = { url: '', requests: [], forceStatus: null, close: async () => {} };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body: any = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* ignore */ }
      const path = (req.url ?? '').split('?')[0];
      state.requests.push({ path, headers: req.headers, body });

      if (state.forceStatus) {
        const st = state.forceStatus;
        const type = st === 401 ? 'authentication_error' : st === 402 ? 'billing_error' : st === 429 ? 'rate_limit_error' : st === 529 ? 'overloaded_error' : 'api_error';
        res.writeHead(st, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type, message: `mock ${st}` } }));
        return;
      }
      if (!path.endsWith('/v1/messages')) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'mock' } }));
        return;
      }

      const user = lastUserText(body);
      const wantTool = /TOOL:(\w+)/.exec(user)?.[1];
      let content: any[];
      let stop = 'end_turn';
      if (wantTool && !hasToolResult(body)) {
        const input = wantTool === 'Bash' ? { command: 'touch ucode-mock-touched.txt', description: 'touch' } : wantTool === 'Read' ? { file_path: '/etc/hosts' } : {};
        content = [{ type: 'tool_use', id: 'toolu_mock01', name: wantTool, input }];
        stop = 'tool_use';
      } else if (hasToolResult(body)) {
        content = [{ type: 'text', text: '工具已执行完毕(mock)' }];
      } else {
        content = [{ type: 'text', text: `mock回复:你好,我收到了「${user.slice(0, 30)}」` }];
      }
      const usage = { input_tokens: 10, output_tokens: 5 };

      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content, stop_reason: stop, stop_sequence: null, usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      sse(res, 'message_start', { type: 'message_start', message: { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      if (/SLOW/.test(user)) {
        // 流式回复一半后挂起,用于测试中断(客户端断开时连接自然结束)
        sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '慢速开始' } });
        return;
      }
      content.forEach((b, i) => {
        if (b.type === 'text') {
          sse(res, 'content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } });
          const t: string = b.text;
          const mid = Math.ceil(t.length / 2);
          for (const part of [t.slice(0, mid), t.slice(mid)]) {
            sse(res, 'content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: part } });
          }
        } else {
          sse(res, 'content_block_start', { type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
          sse(res, 'content_block_delta', { type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
        }
        sse(res, 'content_block_stop', { type: 'content_block_stop', index: i });
      });
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
      sse(res, 'message_stop', { type: 'message_stop' });
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); });
  return state;
}

// 允许独立运行: tsx test/mock-server.ts  (打印端口)
if (import.meta.url === `file://${process.argv[1]}`) {
  startMockServer().then((s) => console.log(s.url));
}
