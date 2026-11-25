// 错误归类与中文提示。所有输出都会经过 redact,确保 key 不会泄漏。

const KEY_RE = /sk-ant-[A-Za-z0-9_\-]{4,}/g;

/** 把任何形如 API key 的片段替换掉 */
export function redact(s: string): string {
  return s.replace(KEY_RE, 'sk-ant-****');
}

export const MSG_401 = 'key 无效或已删除';
export const MSG_402 = '这个 key 所属组织的额度已用完,请到 platform.claude.com 的 Billing 查看';
export const MSG_RETRY = '服务繁忙或触发限流,请稍后重试';

export function messageForStatus(status: number): string | undefined {
  if (status === 401) return MSG_401;
  if (status === 402) return MSG_402;
  if (status === 429 || status === 529) return MSG_RETRY;
  return undefined;
}

/** SDK 助手消息里的 error 字段 → 中文 */
export function messageForAssistantError(code: string): string | undefined {
  switch (code) {
    case 'authentication_failed': return MSG_401;
    case 'billing_error': return MSG_402;
    case 'rate_limit':
    case 'overloaded': return MSG_RETRY;
    default: return undefined;
  }
}

/** 从文本中猜测 HTTP 状态/错误类型(SDK 的错误结果通常只给一段文本) */
export function classifyText(text: string): string | undefined {
  const t = text.toLowerCase();
  if (/\b401\b|authentication_error|invalid x-api-key|invalid api key/.test(t)) return MSG_401;
  if (/\b402\b|billing_error|credit balance|insufficient (credit|balance|funds)|quota/.test(t)) return MSG_402;
  if (/\b429\b|\b529\b|rate_limit|overloaded/.test(t)) return MSG_RETRY;
  return undefined;
}

/** 任意异常 → 对用户展示的中文文案(已脱敏) */
export function describeError(err: unknown): string {
  const anyErr = err as { status?: number; message?: string } | undefined;
  if (anyErr && typeof anyErr.status === 'number') {
    const m = messageForStatus(anyErr.status);
    if (m) return m;
  }
  const raw = redact(String(anyErr?.message ?? err));
  return classifyText(raw) ?? raw;
}
