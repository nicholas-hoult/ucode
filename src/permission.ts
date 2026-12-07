// 权限决策: PermissionPolicy 接口 + 终端单人版 + 可注入 mock + 审计日志。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { auditFile } from './config.ts';
import { briefInput, makeStyle, truncate } from './render.ts';
import type { Style } from './render.ts';

export { briefInput };

export const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'NotebookRead', 'TodoWrite']);

export type DecisionMethod =
  | 'auto-readonly' | 'allowlist' | 'user' | 'user-always' | 'session-always'
  | 'noninteractive-deny' | 'mock' | 'abort' | 'timeout';

export interface PermissionRequest {
  sessionId: string;
  toolName: string;
  input: Record<string, unknown>;
}
export interface PermissionDecision {
  allow: boolean;
  method: DecisionMethod;
  message?: string;
}
/** 以后接多人审批时,实现这个接口即可 */
export interface PermissionPolicy {
  decide(req: PermissionRequest, signal?: AbortSignal): Promise<PermissionDecision>;
}

// ---------- 权限询问的统一样式 ----------

/** 行数: 空串 0;末尾换行不多算一行 */
export function countLines(s: string): number {
  if (s === '') return 0;
  const parts = s.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts.length;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export interface ToolDescription { summary: string }

/** 关键入参摘要: Bash 显示命令;Edit/Write/MultiEdit 显示路径与变更行数概览 */
export function describeToolRequest(toolName: string, input: Record<string, unknown>): ToolDescription {
  const file = str(input.file_path) || str(input.path);
  if (toolName === 'Bash') return { summary: truncate(str(input.command), 120) };
  if (toolName === 'Edit') {
    return { summary: `${file}  (+${countLines(str(input.new_string))} −${countLines(str(input.old_string))})` };
  }
  if (toolName === 'Write') return { summary: `${file}  (新内容 ${countLines(str(input.content))} 行)` };
  if (toolName === 'MultiEdit' && Array.isArray(input.edits)) {
    const edits = input.edits as Array<Record<string, unknown>>;
    const add = edits.reduce((n, e) => n + countLines(str(e.new_string)), 0);
    const del = edits.reduce((n, e) => n + countLines(str(e.old_string)), 0);
    return { summary: `${file}  (${edits.length} 处修改, +${add} −${del})` };
  }
  return { summary: briefInput(input, 120) };
}

export const PERMISSION_PROMPT = '选择 [y/n/a/d](默认 n): ';

/** 权限卡片: 工具名 + 摘要 + 统一的选项行 */
export function formatPermissionCard(toolName: string, input: Record<string, unknown>, style: Style): string {
  const { summary } = describeToolRequest(toolName, input);
  return [
    `${style.dim('┌')} ${style.yellow('权限请求')} · ${style.bold(toolName)}`,
    `${style.dim('│')} ${summary}`,
    `${style.dim('└')} ${style.green('[y] 允许')}  ${style.red('[n] 拒绝')}  ${style.cyan('[a] 本会话总是允许')}  ${style.dim('[d] 查看详情')}`,
  ].join('\n');
}

const DIFF_SIDE_MAX = 12;
function diffLines(text: string, mark: '-' | '+', style: Style): string[] {
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  const paint = mark === '-' ? style.red : style.green;
  const shown = lines.slice(0, DIFF_SIDE_MAX).map((l) => paint(`${mark} ${l}`));
  if (lines.length > DIFF_SIDE_MAX) shown.push(style.dim(`  … 省略 ${lines.length - DIFF_SIDE_MAX} 行`));
  return shown;
}

/** 详情(d): Bash 完整命令;编辑类给出 -/+ 预览(每侧最多 12 行) */
export function formatPermissionDetail(toolName: string, input: Record<string, unknown>, style: Style): string {
  const file = str(input.file_path) || str(input.path);
  const out: string[] = [];
  if (toolName === 'Bash') {
    out.push(str(input.command));
    if (str(input.description)) out.push(style.dim(`说明: ${str(input.description)}`));
  } else if (toolName === 'Edit') {
    out.push(style.bold(file), ...diffLines(str(input.old_string), '-', style), ...diffLines(str(input.new_string), '+', style));
  } else if (toolName === 'Write') {
    out.push(style.bold(file), ...diffLines(str(input.content), '+', style));
  } else if (toolName === 'MultiEdit' && Array.isArray(input.edits)) {
    out.push(style.bold(file));
    (input.edits as Array<Record<string, unknown>>).forEach((e, i) => {
      out.push(style.dim(`@@ 修改 ${i + 1}`), ...diffLines(str(e.old_string), '-', style), ...diffLines(str(e.new_string), '+', style));
    });
  } else {
    out.push(truncate(JSON.stringify(input) ?? '', 600));
  }
  return out.map((l) => `  ${l.split('\n').join('\n  ')}`).join('\n');
}

export interface TerminalPolicyOptions {
  interactive: boolean;
  /** 读取用户应答;返回 null 表示输入结束/被取消(signal 中止时也应返回 null) */
  ask: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  /** 展示权限卡片/详情(默认不展示) */
  show?: (text: string) => void;
  /**
   * 交互 TTY 的菜单: 返回选项下标(0 允许 / 1 本会话总是 / 2 拒绝并说明 / 3 直接拒绝),null = 取消(含 signal 中止)。
   * 提供时取代文字卡片 + ask(管道输入没有菜单,仍走 ask)。
   */
  menu?: (req: { toolName: string; input: Record<string, unknown> }, signal?: AbortSignal) => Promise<number | null>;
  /** 菜单里选了「拒绝并说明」之后追问一行说明;null / 空串 = 不补充。说明会带进拒绝消息,让模型知道怎么改 */
  reason?: (signal?: AbortSignal) => Promise<string | null>;
  style?: Style;
  allowTools?: string[];
  /** 等待应答的超时(毫秒);超时按拒绝处理,0/未设置 = 不超时 */
  timeoutMs?: number;
}

export class TerminalPermissionPolicy implements PermissionPolicy {
  private always = new Set<string>();
  private opts: TerminalPolicyOptions;
  constructor(opts: TerminalPolicyOptions) { this.opts = opts; }

  async decide(req: PermissionRequest, signal?: AbortSignal): Promise<PermissionDecision> {
    const { toolName } = req;
    if (READ_ONLY_TOOLS.has(toolName)) return { allow: true, method: 'auto-readonly' };
    if (this.opts.allowTools?.includes(toolName)) return { allow: true, method: 'allowlist' };
    if (this.always.has(toolName)) return { allow: true, method: 'session-always' };
    if (!this.opts.interactive) {
      return {
        allow: false,
        method: 'noninteractive-deny',
        message: `非交互模式默认拒绝需要审批的工具 ${toolName};可用 --allow-tools ${toolName} 放行`,
      };
    }
    const style = this.opts.style ?? makeStyle(false);
    const { menu } = this.opts;
    if (!menu) this.opts.show?.(formatPermissionCard(toolName, req.input, style));
    for (;;) {
      if (signal?.aborted) return { allow: false, method: 'abort', message: '已中断,已拒绝' };
      const ctl = new AbortController();
      const onAbort = () => ctl.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      let timedOut = false;
      const timer = this.opts.timeoutMs ? setTimeout(() => { timedOut = true; ctl.abort(); }, this.opts.timeoutMs) : undefined;
      let ans: string | null = null;
      let choice: number | null = null;
      let why = '';
      try {
        if (menu) {
          choice = await menu({ toolName, input: req.input }, ctl.signal);
          if (choice === 2 && this.opts.reason && !ctl.signal.aborted) why = ((await this.opts.reason(ctl.signal)) ?? '').trim();
        } else ans = await this.opts.ask(PERMISSION_PROMPT, ctl.signal);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
      if (signal?.aborted) return { allow: false, method: 'abort', message: '已中断,已拒绝' };
      if (timedOut) return { allow: false, method: 'timeout', message: '等待确认超时,已拒绝' };
      if (menu) {
        if (choice === 0) return { allow: true, method: 'user' };
        if (choice === 1) { this.always.add(toolName); return { allow: true, method: 'user-always' }; }
        return { allow: false, method: 'user', message: why ? `用户拒绝了该操作,并说明: ${why}` : '用户拒绝了该操作' };
      }
      const a = (ans ?? '').trim().toLowerCase();
      if (a === 'd') { this.opts.show?.(formatPermissionDetail(toolName, req.input, style)); continue; }
      if (a === 'a') { this.always.add(toolName); return { allow: true, method: 'user-always' }; }
      if (a === 'y' || a === 'yes') return { allow: true, method: 'user' };
      return { allow: false, method: 'user', message: '用户拒绝了该操作' };
    }
  }
}

/** 测试用: 按脚本返回决定 */
export class MockPermissionPolicy implements PermissionPolicy {
  calls: PermissionRequest[] = [];
  private script: (req: PermissionRequest) => boolean | Promise<boolean>;
  constructor(script: (req: PermissionRequest) => boolean | Promise<boolean> = () => true) { this.script = script; }
  async decide(req: PermissionRequest): Promise<PermissionDecision> {
    this.calls.push(req);
    const allow = await this.script(req);
    return { allow, method: 'mock', message: allow ? undefined : 'mock 拒绝' };
  }
}

export const hashInput = (input: unknown) =>
  createHash('sha256').update(JSON.stringify(input) ?? '').digest('hex').slice(0, 12);

/** 审计: 只记录工具名与入参 sha256 前 12 位,不记录入参内容 */
export function appendAudit(entry: { sessionId: string; tool: string; input: unknown; allow: boolean; method: DecisionMethod }): void {
  try {
    const f = auditFile();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      sessionId: entry.sessionId,
      tool: entry.tool,
      inputSha12: hashInput(entry.input),
      decision: entry.allow ? 'allow' : 'deny',
      method: entry.method,
    });
    fs.appendFileSync(f, line + '\n', { mode: 0o600 });
  } catch { /* 审计失败不应中断会话 */ }
}

/** 把 PermissionPolicy 适配成 SDK 的 canUseTool,并写审计 */
export function makeCanUseTool(policy: PermissionPolicy, sessionId: string, onDecision?: (d: PermissionDecision, tool: string) => void): CanUseTool {
  return async (toolName, input, { signal }) => {
    let d: PermissionDecision;
    try {
      d = await policy.decide({ sessionId, toolName, input }, signal);
    } catch {
      d = { allow: false, method: 'abort', message: '权限决策失败,已拒绝' };
    }
    appendAudit({ sessionId, tool: toolName, input, allow: d.allow, method: d.method });
    onDecision?.(d, toolName);
    return d.allow
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: d.message ?? '已拒绝' };
  };
}
