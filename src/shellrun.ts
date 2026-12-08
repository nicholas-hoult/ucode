// `!` 开头的本地 shell。只负责执行和把输出收成可展示的文本,不碰模型。
import { spawnSync } from 'node:child_process';

export interface ShellResult { code: number | null; output: string }

export function formatShellOutput(output: string, maxLines = 40): string {
  const lines = output.replace(/\s+$/, '').split('\n');
  if (lines.length <= maxLines) return lines.join('\n');
  return [...lines.slice(0, maxLines), `… +${lines.length - maxLines} lines`].join('\n');
}

/** 附在下一条用户提示前面,让模型看到刚才的命令和输出 */
export function shellContext(cmd: string, output: string, code: number | null): string {
  return `我在项目目录执行了 shell 命令(退出码 ${code ?? '?'}):\n$ ${cmd}\n${output}`;
}

export function runShell(cmd: string, cwd: string, timeoutMs = 30_000): ShellResult {
  const shell = process.env.SHELL || '/bin/sh';
  const r = spawnSync(shell, ['-lc', cmd], {
    cwd, timeout: timeoutMs, encoding: 'utf8', maxBuffer: 1024 * 1024,
  });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  return { code: r.status, output: formatShellOutput(output) };
}
