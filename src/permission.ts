// 权限决策: PermissionPolicy 接口 + 终端单人版 + 可注入 mock + 审计日志。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { auditFile } from './config.ts';

export const READ_ONLY_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'NotebookRead', 'TodoWrite']);

export type DecisionMethod =
  | 'auto-readonly' | 'allowlist' | 'user' | 'user-always' | 'session-always'
  | 'noninteractive-deny' | 'mock' | 'abort';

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

export function briefInput(input: Record<string, unknown>, max = 80): string {
  const pick = (input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? input.query) as unknown;
  const v = typeof pick === 'string' ? pick : Object.values(input).find((x) => typeof x === 'string');
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ') : '';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

export interface TerminalPolicyOptions {
  interactive: boolean;
  /** 读取用户回答;返回 null 表示输入已结束 */
  ask: (prompt: string) => Promise<string | null>;
  allowTools?: string[];
}

export class TerminalPermissionPolicy implements PermissionPolicy {
  private always = new Set<string>();
  private opts: TerminalPolicyOptions;
  constructor(opts: TerminalPolicyOptions) { this.opts = opts; }

  async decide(req: PermissionRequest): Promise<PermissionDecision> {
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
    const ans = await this.opts.ask(`\n? 允许工具 ${toolName}(${briefInput(req.input)})? [y/N/a(本会话总是)] `);
    const a = (ans ?? '').trim().toLowerCase();
    if (a === 'a') { this.always.add(toolName); return { allow: true, method: 'user-always' }; }
    if (a === 'y' || a === 'yes') return { allow: true, method: 'user' };
    return { allow: false, method: 'user', message: '用户拒绝了该操作' };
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
