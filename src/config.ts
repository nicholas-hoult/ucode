// 路径与通用配置。所有 ucode 自有数据都放在 ~/.config/ucode 下,绝不写 ~/.claude。
import os from 'node:os';
import path from 'node:path';

/** ucode 自有目录(尊重 HOME 环境变量,便于隔离测试) */
export function ucodeHome(): string {
  return path.join(os.homedir(), '.config', 'ucode');
}
export const lockDir = () => path.join(ucodeHome(), 'locks');
export const metaDir = () => path.join(ucodeHome(), 'meta');
export const auditFile = () => path.join(ucodeHome(), 'audit.jsonl');
export const historyFile = () => path.join(ucodeHome(), 'history');
export const credentialsFile = () => path.join(ucodeHome(), 'credentials');

/** 与原版一致的 CLAUDE_CONFIG_DIR 默认值 */
export function defaultClaudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 会话 id 会拼进文件名,必须严格校验,防止路径穿越 */
export function assertSessionId(id: string): void {
  if (!UUID_RE.test(id)) throw new Error(`无效的会话 id: ${id.slice(0, 50)}`);
}

/** 判定活跃的时间窗口(秒),默认 15 */
export function activeWindowSecs(override?: string | number): number {
  const raw = override ?? process.env.UCODE_ACTIVE_WINDOW_SECS;
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 15;
}
