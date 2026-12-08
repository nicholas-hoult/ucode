// 为什么单独测: `!` 把命令跑在项目目录里,输出再附到下一条提示。错了的样子:
// 命令跑错目录、失败被当成成功、超长输出把终端刷满、模型看不到刚才的输出。
import { describe, expect, it } from 'vitest';
import { formatShellOutput, runShell, shellContext } from '../src/shellrun.ts';

describe('formatShellOutput / shellContext', () => {
  it('超出行数时折叠', () => {
    const text = Array.from({ length: 5 }, (_, i) => `l${i}`).join('\n');
    expect(formatShellOutput(text, 3)).toBe('l0\nl1\nl2\n… +2 lines');
  });
  it('上下文里带命令、退出码和输出', () => {
    expect(shellContext('ls', 'a.ts', 0)).toContain('$ ls');
    expect(shellContext('ls', 'a.ts', 0)).toContain('退出码 0');
  });
});

describe('runShell', () => {
  it('在给定目录执行并带回输出与退出码', () => {
    const ok = runShell('printf hi', process.cwd());
    expect(ok.output).toBe('hi');
    expect(ok.code).toBe(0);
    const bad = runShell('exit 3', process.cwd());
    expect(bad.code).toBe(3);
  });
});
