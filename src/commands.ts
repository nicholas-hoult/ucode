// 斜杠命令: 解析、解析歧义、补全、帮助文本。命令的执行在 cli.ts(需要会话状态)。

export interface CommandDef {
  name: string;
  args?: string;
  desc: string;
  aliases?: string[];
}

export const COMMANDS: CommandDef[] = [
  { name: 'clear', desc: '新开一个会话(旧会话保留,可用 /resume 恢复)' },
  { name: 'compact', desc: '压缩当前会话的上下文' },
  { name: 'cost', desc: '显示本会话的花费' },
  { name: 'exit', aliases: ['quit'], desc: '退出 ucode' },
  { name: 'help', desc: '显示本帮助' },
  { name: 'key', desc: '显示登录状态(key 只显示末 4 位)' },
  { name: 'model', args: '[名称]', desc: '查看或切换模型(之后的轮次生效)' },
  { name: 'resume', args: '[id]', desc: '续接会话;不带参数时从最近会话中选择' },
  { name: 'sessions', desc: '按项目分组列出最近的会话' },
];

export interface ParsedSlash { name: string; args: string }

/** 只有以 /名称 开头(后面是空白或结束)才算命令;/tmp/x 之类的路径当作普通提示 */
export function parseSlash(line: string): ParsedSlash | null {
  const m = /^\s*\/([A-Za-z][\w-]*)(?:\s+([\s\S]*?))?\s*$/.exec(line);
  if (!m) return null;
  return { name: m[1].toLowerCase(), args: m[2] ?? '' };
}

export type Resolved =
  | { kind: 'ok'; cmd: CommandDef }
  | { kind: 'ambiguous'; candidates: CommandDef[] }
  | { kind: 'unknown'; suggestions: string[] };

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

export function resolveCommand(name: string): Resolved {
  const n = name.toLowerCase();
  const exact = COMMANDS.find((c) => c.name === n || c.aliases?.includes(n));
  if (exact) return { kind: 'ok', cmd: exact };
  const pre = COMMANDS.filter((c) => c.name.startsWith(n));
  if (pre.length === 1) return { kind: 'ok', cmd: pre[0] };
  if (pre.length > 1) return { kind: 'ambiguous', candidates: pre };
  const suggestions = COMMANDS.filter((c) => editDistance(n, c.name) <= 2 || (n.length >= 3 && c.name.includes(n))).map((c) => c.name);
  return { kind: 'unknown', suggestions };
}

/** 行首 `/前缀`(还没有参数)对应的命令,最多 5 条。不是这种输入时返回空 */
export function slashMatches(line: string, limit = 5): CommandDef[] {
  const m = /^\/([A-Za-z][\w-]*)?$/.exec(line);
  if (!m) return [];
  const prefix = (m[1] ?? '').toLowerCase();
  return COMMANDS.filter((c) => c.name.startsWith(prefix)).slice(0, limit);
}

/** readline 的 completer: 只补全行首的 /前缀(尚无参数时) */
export function completeLine(line: string): [string[], string] {
  const m = /^\/([A-Za-z][\w-]*)?$/.exec(line);
  if (!m) return [[], line];
  const prefix = (m[1] ?? '').toLowerCase();
  return [COMMANDS.filter((c) => c.name.startsWith(prefix)).map((c) => '/' + c.name), line];
}

export function helpText(): string {
  const w = Math.max(...COMMANDS.map((c) => (c.name + (c.args ? ' ' + c.args : '')).length)) + 3;
  const rows = COMMANDS.map((c) => `  /${(c.name + (c.args ? ' ' + c.args : '')).padEnd(w)}${c.desc}`);
  return [
    '斜杠命令(可只输入唯一前缀;终端里 ↑↓ 选择,Tab 填入):',
    ...rows,
    '',
    '输入:',
    '  行尾 \\ 续行;单独一行 """ 开始/结束多行块;↑/↓ 历史',
    '按键:',
    '  Esc        中断当前轮(排队的下一条提示保留)',
    '  Ctrl+C     中断当前轮;2 秒内再按一次退出(空闲时:清空输入,再按退出)',
    '  Ctrl+D     空行时退出',
    '  Ctrl+R     搜索历史提示',
    '  Ctrl+G     用 $VISUAL / $EDITOR 编辑当前输入',
    '  ?          空输入时展开快捷键',
    '  !命令      在项目目录执行 shell,输出留在终端;下一条提示会带上这段输出',
    '  @路径      模糊引用文件,候选在输入区上方',
  ].join('\n');
}
