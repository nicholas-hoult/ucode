// 渲染层: 颜色/样式、格式化纯函数、流式 Renderer、Spinner。
// 文本增量写 stdout(便于管道);工具调用、错误、页脚写 stderr。
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { classifyText, messageForAssistantError, redact } from './errors.ts';

export interface Out { write(s: string): unknown }
type StreamLike = { isTTY?: boolean };
type Env = Record<string, string | undefined>;

// ---------- 颜色 / 动画开关 ----------

/** 是否输出颜色: 目标流是 TTY、NO_COLOR 为空或未设置、TERM 不是 dumb */
export function colorEnabled(env: Env, stream: StreamLike): boolean {
  if (!stream.isTTY) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.TERM === 'dumb') return false;
  return true;
}

/** 动画(spinner)只在 TTY 且 TERM 不是 dumb 时开启 */
export function animationEnabled(env: Env, stream: StreamLike): boolean {
  return !!stream.isTTY && env.TERM !== 'dumb';
}

export interface Style {
  bold(s: string): string;
  dim(s: string): string;
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  cyan(s: string): string;
}

export function makeStyle(enabled: boolean): Style {
  const wrap = (open: number, close: number) => (s: string) => (enabled ? `\u001b[${open}m${s}\u001b[${close}m` : s);
  return {
    bold: wrap(1, 22), dim: wrap(2, 22), red: wrap(31, 39),
    green: wrap(32, 39), yellow: wrap(33, 39), cyan: wrap(36, 39),
  };
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g;
export const stripAnsi = (s: string) => s.replace(ANSI_RE, '');

// ---------- 格式化纯函数 ----------

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m${total % 60}s`;
}

/** 折叠空白并按字符(非 UTF-16 单元)截断 */
export function truncate(s: string, max: number): string {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
}

export const formatCost = (usd: number) => `$${usd.toFixed(4)}`;

/** 工具入参的简要摘要(命令/路径/模式/URL 等) */
export function briefInput(input: Record<string, unknown>, max = 80): string {
  const pick = (input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query) as unknown;
  const v = typeof pick === 'string' ? pick : Object.values(input).find((x) => typeof x === 'string');
  return typeof v === 'string' ? truncate(v, max) : '';
}

export function toolCallLine(name: string, input: Record<string, unknown>, style: Style): string {
  return `${style.cyan('▸')} ${style.bold(name)}${style.dim(`(${briefInput(input)})`)}`;
}

export function toolResultLine(ok: boolean, ms: number, summary: string, style: Style): string {
  const mark = ok ? style.green('✓') : style.red('✗');
  const tail = summary ? ` · ${summary}` : '';
  return `  ${mark} ${style.dim(formatDuration(ms) + tail)}`;
}

/** 工具结果内容(字符串或内容块数组)→ 一行摘要 */
export function summarizeToolResult(content: unknown): string {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
  }
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  if (lines.length === 0) return '';
  const first = truncate(lines[0], 60);
  return lines.length > 1 ? `${first} … (共 ${lines.length} 行)` : first;
}

export function errorLine(msg: string, style: Style): string {
  return `${style.red('错误:')} ${msg}`;
}

export interface FooterInfo {
  model?: string;
  sessionId: string;
  turnCostUsd?: number;
  totalCostUsd?: number;
  /** 上下文占用百分比(0-100) */
  contextPct?: number;
}

/** 页脚(状态栏)一行 */
export function footerLine(f: FooterInfo, style: Style): string {
  const parts: string[] = [];
  if (f.model) parts.push(f.model);
  parts.push(f.sessionId.slice(0, 8));
  if (f.turnCostUsd !== undefined) parts.push(`本轮 ${formatCost(f.turnCostUsd)}`);
  if (f.totalCostUsd !== undefined) parts.push(`累计 ${formatCost(f.totalCostUsd)}`);
  if (f.contextPct !== undefined) parts.push(`上下文 ${Math.round(f.contextPct)}%`);
  return style.dim(`── ${parts.join(' · ')} ──`);
}

/** 非 TTY 的纯文本花费摘要(P0 兼容格式,脚本可解析) */
export function plainCostLine(sessionId: string, turnCostUsd: number | undefined, totalCostUsd: number): string {
  const turn = turnCostUsd !== undefined ? ` · 本轮 ${formatCost(turnCostUsd)}` : '';
  return `── 会话 ${sessionId.slice(0, 8)}${turn} · 累计 ${formatCost(totalCostUsd)}`;
}

// ---------- Spinner(仅 TTY) ----------

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export class Spinner {
  private timer?: NodeJS.Timeout;
  private i = 0;
  private out: Out;
  private style: Style;
  private enabled: boolean;
  constructor(out: Out, style: Style, enabled: boolean) { this.out = out; this.style = style; this.enabled = enabled; }
  get active() { return this.timer !== undefined; }
  start(label = '思考中') {
    if (!this.enabled || this.timer) return;
    const draw = () => this.out.write(`\r${this.style.dim(`${FRAMES[this.i++ % FRAMES.length]} ${label}…`)}`);
    draw();
    this.timer = setInterval(draw, 90);
    this.timer.unref?.();
  }
  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    this.out.write('\r\u001b[K');
  }
}

// ---------- 流式 Renderer ----------

export interface HandleResult {
  costUsd?: number;
  error?: string;
  isResult?: boolean;
  model?: string;
  compacted?: boolean;
}

export interface RendererOptions {
  style?: Style;
  /** stderr 上是否允许 spinner 动画 */
  animate?: boolean;
}

export class Renderer {
  private streamed = new Set<string>();
  private midLine = false;
  private tools = new Map<string, { name: string; t0: number }>();
  private out: Out;
  private err: Out;
  readonly style: Style;
  private spinner: Spinner;

  constructor(out: Out, err: Out, opts: RendererOptions = {}) {
    this.out = out;
    this.err = err;
    this.style = opts.style ?? makeStyle(false);
    this.spinner = new Spinner(err, this.style, opts.animate ?? false);
  }

  beginTurn() { this.spinner.start('思考中'); }
  endTurn() { this.quiet(); }
  /** 任何输出之前先停掉 spinner */
  quiet() { this.spinner.stop(); }

  notice(s: string) { this.quiet(); this.nl(); this.err.write(s + '\n'); }
  errorNotice(msg: string) { this.notice(errorLine(msg, this.style)); }

  private nl() { if (this.midLine) { this.out.write('\n'); this.midLine = false; } }

  handle(m: SDKMessage): HandleResult {
    const any = m as any;
    if (m.type === 'system') {
      if (any.subtype === 'init') return { model: typeof any.model === 'string' ? any.model : undefined };
      if (any.subtype === 'compact_boundary') {
        this.notice(this.style.dim('✓ 已压缩上下文'));
        return { compacted: true };
      }
      return {};
    }
    if (m.type === 'stream_event') {
      const ev = any.event;
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
        this.quiet();
        this.out.write(ev.delta.text);
        this.midLine = !String(ev.delta.text).endsWith('\n');
        this.streamed.add(any.api_message_id ?? '');
      }
      return {};
    }
    if (m.type === 'assistant') {
      const id = any.api_message_id ?? any.message?.id ?? '';
      const blocks = any.message?.content ?? [];
      for (const b of blocks) {
        if (any.error) break; // 出错的助手消息正文是 SDK 的英文提示,统一用中文错误替代
        if (b.type === 'text' && !this.streamed.has(id) && b.text) {
          this.quiet();
          this.out.write(b.text + '\n');
        } else if (b.type === 'tool_use') {
          this.quiet();
          this.nl();
          this.tools.set(b.id, { name: b.name, t0: Date.now() });
          this.err.write(toolCallLine(b.name, b.input ?? {}, this.style) + '\n');
        }
      }
      this.nl();
      if (any.error) return { error: messageForAssistantError(any.error) ?? `请求出错: ${any.error}` };
      return {};
    }
    if (m.type === 'user') {
      const content = any.message?.content;
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type !== 'tool_result') continue;
          const started = this.tools.get(b.tool_use_id);
          if (!started) continue;
          this.tools.delete(b.tool_use_id);
          this.quiet();
          this.nl();
          this.err.write(toolResultLine(!b.is_error, Date.now() - started.t0, summarizeToolResult(b.content), this.style) + '\n');
          this.spinner.start('思考中');
        }
      }
      return {};
    }
    if (m.type === 'result') {
      this.quiet();
      this.nl();
      const costUsd: number | undefined = typeof any.total_cost_usd === 'number' ? any.total_cost_usd : undefined;
      if (any.is_error || any.subtype !== 'success') {
        const text = redact(String(any.result ?? (any.errors ?? []).join('; ') ?? any.subtype));
        return { isResult: true, costUsd, error: classifyText(text) ?? (text || `运行出错(${any.subtype})`) };
      }
      return { isResult: true, costUsd };
    }
    return {};
  }
}
