// 封装 SDK query() 与流式渲染。保持 SDK 默认行为,不改写任何标识/请求头。
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { briefInput, makeCanUseTool } from './permission.ts';
import type { PermissionPolicy } from './permission.ts';
import { classifyText, messageForAssistantError, redact } from './errors.ts';

export interface Out { write(s: string): unknown }

/** 文本到 stdout(便于管道),状态/工具信息到 stderr */
export class Renderer {
  private streamed = new Set<string>();
  private midLine = false;
  private out: Out;
  private err: Out;
  constructor(out: Out, err: Out) { this.out = out; this.err = err; }

  notice(s: string) { this.nl(); this.err.write(s + '\n'); }

  private nl() { if (this.midLine) { this.out.write('\n'); this.midLine = false; } }

  handle(m: SDKMessage): { costUsd?: number; error?: string; isResult?: boolean } {
    if (m.type === 'stream_event') {
      const ev = m.event as any;
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        this.out.write(ev.delta.text);
        this.midLine = !String(ev.delta.text).endsWith('\n');
        const id = (m as any).api_message_id ?? '';
        this.streamed.add(id);
      }
      return {};
    }
    if (m.type === 'assistant') {
      const id = (m as any).api_message_id ?? (m.message as any)?.id ?? '';
      const blocks = (m.message as any)?.content ?? [];
      for (const b of blocks) {
        if (m.error) break; // 出错的助手消息正文是 SDK 的英文提示,统一用中文错误替代
        if (b.type === 'text' && !this.streamed.has(id) && b.text) {
          this.out.write(b.text + '\n');
        } else if (b.type === 'tool_use') {
          this.nl();
          this.err.write(`▸ 工具 ${b.name}(${briefInput(b.input ?? {})})\n`);
        }
      }
      this.nl();
      if (m.error) return { error: messageForAssistantError(m.error) ?? `请求出错: ${m.error}` };
      return {};
    }
    if (m.type === 'result') {
      this.nl();
      const r = m as any;
      const costUsd: number | undefined = typeof r.total_cost_usd === 'number' ? r.total_cost_usd : undefined;
      if (r.is_error || r.subtype !== 'success') {
        const text = redact(String(r.result ?? (r.errors ?? []).join('; ') ?? r.subtype));
        return { isResult: true, costUsd, error: classifyText(text) ?? (text || `运行出错(${r.subtype})`) };
      }
      return { isResult: true, costUsd };
    }
    return {};
  }
}

export interface TurnOptions {
  prompt: string;
  sessionId: string;
  /** true: 用 sessionId 新建;false: 用 resume 续接 */
  isNew: boolean;
  cwd: string;
  apiKey: string;
  baseUrl?: string;
  configDir?: string;
  policy: PermissionPolicy;
  renderer: Renderer;
  abort?: AbortController;
  model?: string;
}

export interface TurnResult {
  /** SDK 报告的会话累计花费(含续接前的历史) */
  totalCostUsd?: number;
  error?: string;
}

export async function runTurn(o: TurnOptions): Promise<TurnResult> {
  // 只用 API key: 去掉订阅 OAuth 相关变量,避免走订阅登录
  const env: Record<string, string | undefined> = { ...process.env, ANTHROPIC_API_KEY: o.apiKey };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_AUTH_TOKEN;
  if (o.baseUrl) env.ANTHROPIC_BASE_URL = o.baseUrl;
  if (o.configDir) env.CLAUDE_CONFIG_DIR = o.configDir;

  const q = query({
    prompt: o.prompt,
    options: {
      cwd: o.cwd,
      env,
      settingSources: ['user', 'project', 'local'],
      includePartialMessages: true,
      canUseTool: makeCanUseTool(o.policy, o.sessionId, (d, tool) => {
        if (!d.allow) o.renderer.notice(`✗ 已拒绝 ${tool}: ${d.message ?? ''}`);
      }),
      abortController: o.abort,
      ...(o.model ? { model: o.model } : {}),
      ...(o.isNew ? { sessionId: o.sessionId } : { resume: o.sessionId }),
    },
  });

  const res: TurnResult = {};
  try {
    for await (const m of q) {
      const r = o.renderer.handle(m);
      if (r.costUsd !== undefined) res.totalCostUsd = r.costUsd;
      if (r.error && !res.error) res.error = r.error;
    }
  } catch (e) {
    if (o.abort?.signal.aborted) res.error = '已中断';
    else res.error = classifyText(String((e as Error)?.message)) ?? redact(String((e as Error)?.message ?? e));
  }
  return res;
}
