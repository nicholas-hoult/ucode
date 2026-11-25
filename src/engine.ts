// 封装 SDK query()。保持 SDK 默认行为,不改写任何标识/请求头。
// 每轮用「流式输入」模式(单条用户消息的异步迭代器): 这样 interrupt() 与 getContextUsage() 才可用。
import { query } from '@anthropic-ai/claude-agent-sdk';
import { makeCanUseTool } from './permission.ts';
import type { PermissionPolicy } from './permission.ts';
import { classifyText, redact } from './errors.ts';
import type { Renderer } from './render.ts';

export { Renderer } from './render.ts';
export type { Out } from './render.ts';

/** 轮运行期间可用的控制柄 */
export interface TurnControl {
  /** hard=false: 请求 SDK 优雅中断(失败或 3 秒仍未结束则强制 abort);hard=true: 立即 abort */
  interrupt(hard?: boolean): void;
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
  /** 结束时读取上下文用量(会多一次本地控制请求,不产生 API 花费) */
  wantContext?: boolean;
  onControl?: (c: TurnControl | undefined) => void;
}

export interface TurnResult {
  /** SDK 报告的会话累计花费(含续接前的历史) */
  totalCostUsd?: number;
  error?: string;
  /** 本轮被用户中断 */
  interrupted?: boolean;
  /** SDK init 消息报告的模型 */
  model?: string;
  /** 上下文占用百分比(0-100) */
  contextPct?: number;
  /** 本轮出现了 compact_boundary */
  compacted?: boolean;
}

const INTERRUPT_GRACE_MS = 3000;

export async function runTurn(o: TurnOptions): Promise<TurnResult> {
  // 只用 API key: 去掉订阅 OAuth 相关变量,避免走订阅登录
  const env: Record<string, string | undefined> = { ...process.env, ANTHROPIC_API_KEY: o.apiKey };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_AUTH_TOKEN;
  if (o.baseUrl) env.ANTHROPIC_BASE_URL = o.baseUrl;
  if (o.configDir) env.CLAUDE_CONFIG_DIR = o.configDir;

  const abort = o.abort ?? new AbortController();
  let closeInput!: () => void;
  const gate = new Promise<void>((r) => { closeInput = r; });
  async function* input() {
    yield { type: 'user' as const, message: { role: 'user' as const, content: o.prompt }, parent_tool_use_id: null };
    await gate; // 保持输入打开,直到本轮 result 之后才关闭
  }

  const q = query({
    prompt: input() as any,
    options: {
      cwd: o.cwd,
      env,
      settingSources: ['user', 'project', 'local'],
      includePartialMessages: true,
      canUseTool: makeCanUseTool(o.policy, o.sessionId, (d, tool) => {
        if (!d.allow) o.renderer.notice(`✗ 已拒绝 ${tool}: ${d.message ?? ''}`);
      }),
      abortController: abort,
      ...(o.model ? { model: o.model } : {}),
      ...(o.isNew ? { sessionId: o.sessionId } : { resume: o.sessionId }),
    },
  });

  const res: TurnResult = {};
  let interrupted = false;
  let finished = false;
  o.onControl?.({
    interrupt(hard) {
      if (finished) return;
      interrupted = true;
      if (hard) { abort.abort(); return; }
      q.interrupt().catch(() => abort.abort());
      const t = setTimeout(() => { if (!finished) abort.abort(); }, INTERRUPT_GRACE_MS);
      t.unref?.();
    },
  });

  o.renderer.beginTurn();
  try {
    for await (const m of q) {
      const r = o.renderer.handle(m);
      if (r.costUsd !== undefined) res.totalCostUsd = r.costUsd;
      if (r.model) res.model = r.model;
      if (r.compacted) res.compacted = true;
      if (r.error && !res.error) res.error = r.error;
      if (r.isResult) {
        if (o.wantContext && !interrupted && !res.error) {
          try {
            const u = await Promise.race([
              q.getContextUsage({ detail: 'summary' }),
              new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000).unref?.()),
            ]);
            if (typeof u.percentage === 'number') res.contextPct = u.percentage;
          } catch { /* 页脚可以没有上下文用量 */ }
        }
        closeInput();
      }
    }
  } catch (e) {
    if (!interrupted && !abort.signal.aborted) {
      res.error = classifyText(String((e as Error)?.message)) ?? redact(String((e as Error)?.message ?? e));
    }
  } finally {
    finished = true;
    closeInput();
    o.renderer.endTurn();
    o.onControl?.(undefined);
  }
  if (interrupted || abort.signal.aborted) {
    res.interrupted = true;
    delete res.error; // 中断导致的错误结果不算错误
  }
  return res;
}
