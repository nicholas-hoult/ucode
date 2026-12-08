# ucode

基于 Claude Agent SDK 构建的命令行工具(P0 原型)。使用你自己的 Anthropic API key(BYOK),
与原版 Claude Code 共享同一份会话。

> ucode 不是 Claude Code,也不冒充它:只使用官方 `@anthropic-ai/claude-agent-sdk` 的公开 API,
> 保持 SDK 默认行为(入口标识、请求头、User-Agent 均不改写),**只支持 API key,不接入订阅 OAuth 登录**。

## 背景

Claude Code 的能力通过官方 Agent SDK 以 API 的形式开放,会话也是 SDK 能列出、续接、分叉的。ucode 就是**用这套 API 自己做的一个命令行工具**:
自带 API key,只用 SDK 的公开接口,和 Claude Code 共享同一份会话,并把终端体验做得接近它。
所以它刻意不做三件事:不改写 SDK 的请求标识,不接入订阅登录,不直接读写会话文件。

## 状态

P0 原型(0.0.1)。测试使用本地 mock 的 Messages 服务,**真实 API 的表现未验证**(详见「已知限制」)。欢迎提 Issue。

## 效果

![ucode --help：命令、选项与环境变量](screenshots/help.jpg)

*（截图是 `ucode --help` 的真实输出，在隔离的临时目录里运行。交互界面需要真实 API key，所以没有放。）*

## 安装

要求 Node ≥ 22.18(直接运行 TypeScript 源码,无需构建),pnpm。

```bash
pnpm install
pnpm link --global      # 可选:得到全局命令 ucode;也可直接 node bin/ucode.mjs
```

## 登录(BYOK)

```bash
ucode login     # 隐藏输入粘贴 key → 发一个 max_tokens=1 的请求验证 → 存入钥匙串
ucode whoami    # 已登录: key ****abcd(只显示末 4 位)
ucode logout    # 删除
```

- 存储: macOS 钥匙串(service `ucode`,account `anthropic-api-key`);非 macOS 退回 `~/.config/ucode/credentials`(权限 600)。
- 环境变量 `ANTHROPIC_API_KEY` 优先于钥匙串;`ANTHROPIC_BASE_URL` 透传给 SDK(以及 `login` 的验证请求)。
- key 不会写入日志、配置、会话文件或错误信息。
- 错误提示: 401 → key 无效或已删除;402/余额类 → 额度已用完,请到 platform.claude.com 的 Billing 查看;429/529 → 稍后重试。

## 用法

```bash
ucode                        # 交互模式(/exit 退出)
ucode -p "提示"               # 非交互一次性运行
ucode sessions               # 按项目目录分组列出最近会话(相对时间、摘要、占用标记);--here 只看当前目录
ucode -r <id>                # 续接  (--resume)
ucode --continue             # 续接当前目录最近的会话
ucode --fork <id>            # 分叉成新会话后继续
ucode --config-dir <dir>     # 覆盖 CLAUDE_CONFIG_DIR(默认 ~/.claude)
ucode --allow-tools Bash,Edit -p "..."   # 非交互模式放行的工具
ucode --active-window 30     # 「其他程序正在使用」的判定窗口秒数(默认 15;也可用 UCODE_ACTIVE_WINDOW_SECS)
```

### 交互模式(TUI)

纯终端、滚动式输出、零第三方运行时依赖(Node 内置 + ANSI;输入框自己读键、自己重绘)。设计取舍:不用 Ink / blessed 等框架(体积大、依赖多、难自动化测试,也会破坏「文本到 stdout 便于管道」),只用 Node 内置的 `process.stdin` raw 模式与 ANSI 转义。

斜杠命令(只输入唯一前缀即可,如 `/he`;`Tab` 补全;未知命令会给相近建议):

| 命令 | 作用 |
| --- | --- |
| `/help` | 命令与按键帮助 |
| `/exit`(`/quit`) | 退出 |
| `/clear` | 新开会话(旧会话保留) |
| `/resume [id]` | 续接会话;无参数时按项目分组列出最近 30 个,输入编号或 id 前缀选择;选中其他项目的会话会把工作目录切到该会话的 cwd |
| `/sessions` | 按项目分组列出会话 |
| `/model [名称]` | 查看/切换模型(从下一轮起生效) |
| `/cost` | 本会话累计与上一轮花费 |
| `/compact` | 压缩上下文(交给 SDK 的 `/compact`;未收到压缩边界时会明确提示) |
| `/key` | 登录状态(key 只显示末 4 位) |

输入与按键:

| 按键 | 行为 |
| --- | --- |
| 行尾 `\` + Enter / Alt+Enter / Ctrl+J | 在输入框里换行;多行文本整条提交,且不当作 ucode 斜杠命令。短粘贴原样进入输入区;4 行或 500 字以上收成 `[Pasted text #N +M lines]`,提交时展开 |
| 单独一行 `"""` | 开始/结束多行块(兼容旧写法) |
| ↑ / ↓ | 历史回溯(持久化);多行输入里先在行间移动。斜杠菜单或 `@` 候选打开时改为移动选中项 |
| ← → / Home End / Ctrl+A E / Alt+B F | 光标移动(按字符,中文不会拆开) |
| Ctrl+K / U / W / Delete / Alt+退格 | 删到行尾 / 删到行首 / 删前一个词 / 删光标处 / 删前一个词 |
| `/` 与 `@` | 候选画在输入区上方。`@` 用 ↑↓ 选择,Tab / Enter 采用。`/` 用 ↑↓ 选择,Tab 或 Enter 填入命令(已经是完整命令时 Enter 提交) |
| `?` | 输入为空时展开快捷键 |
| `!命令` | 在当前目录执行 shell,输出留在终端,不立刻请求模型;下一条提示会带上命令和输出 |
| Tab | 斜杠菜单打开时填入当前选中的命令 |
| Ctrl+R | 搜索历史提示(列表、预览、过滤)。Enter 填入,Esc 取消 |
| Ctrl+G | 用 `$VISUAL` 或 `$EDITOR` 编辑当前输入 |
| Esc | 中断当前轮。中断前已经打好的下一条提示保留,本轮结束后继续发送 |
| Ctrl+C | 轮运行中: 中断,2 秒内再按退出(退出码 130);空闲时: 有输入则清空,空行第一次提示、2 秒内第二次退出 |
| Ctrl+D | 空行时退出 |
| 轮运行中打字 | 内容进入队列,本轮结束后按回车分成的顺序自动发送 |
| 权限询问 | 交互终端: 圆角框菜单,↑↓ 选择 + Enter 确认,数字键 1/2/3 直选(`y`/`a`/`n` 也可),**Esc 拒绝**;框内直接显示 Bash 命令 / Edit 的 diff / Write 预览。管道输入: 文字卡片,`y` / `n` / `a` / `d`,其余一律拒绝 |

- 工具调用折叠为一行 `▸ Bash(npm test)`,完成后补 `✓ 1.2s · 摘要`(失败 `✗`)。
- TTY 下每轮结束打印页脚 `模型 · 会话前 8 位 · 本轮 $ · 累计 $ · 上下文 N%`(上下文来自 SDK `getContextUsage()`);非 TTY 只输出一行纯文本花费摘要,不出模型/上下文。
- 权限询问等待超时(默认 300 秒,`UCODE_PERMISSION_TIMEOUT_SECS` 可改)一律按**拒绝**,绝不超时自动允许。
- 会话列表标记: `[当前]`、`[占用中]`(另一个存活的 ucode 持有锁)、`[可能正被其他程序使用]`(JSONL 刚被他人修改)。

颜色与动画: 遵守 [`NO_COLOR`](https://no-color.org)(非空即关);stdout/stderr 不是 TTY 或 `TERM=dumb` 时自动关闭颜色与 spinner。`COLORTERM=truecolor`(或 `24bit`)时横线、次要文字和选中行用真彩色,否则退回 256 色或 16 色。

**历史与隐私**: 输入历史写在 `~/.config/ucode/history`(权限 600,每行一个 `{"text","at"}`,仍能读旧的 JSON 字符串行,最多 1000 条,连续重复只存一条)。
只保存你输入的提示,不保存 API key;含 `sk-ant-` 的输入一律不写入历史(兜底措施,别把 key 粘进提示里)。
仅在 TTY 交互模式下记录,`-p` 与管道输入不写历史。历史里的提示是明文,如含敏感内容请自行删除该文件。

输出: 文本增量写 stdout(便于管道),工具调用、花费、错误写 stderr。花费来自 SDK 的 `total_cost_usd`(估算值,非账单)。
退出码: 0 成功;1 出错;2 参数错误;3 会话被占用/被其他程序使用。

### 权限

- 只读工具(Read/Glob/Grep/LS/WebFetch/WebSearch 等)自动允许;其余在终端询问 `[y/N/a(本会话总是)]`。
- `-p` 模式默认拒绝需要审批的工具并说明,可用 `--allow-tools` 白名单放行。
- 你的 `settings.json` 里已有的 allow/deny 规则仍然先生效(`settingSources: user/project/local`),`canUseTool` 只处理未被规则决定的请求。
- 决策封装在 `PermissionPolicy` 接口(`src/permission.ts`),以后可接多人审批。
- 审计: `~/.config/ucode/audit.jsonl`,每行只含 时间、sessionId、工具名、入参 sha256 前 12 位、决定、决定方式,**不含入参内容**。

## 与原版 Claude Code 共享会话的规则

- 会话由 SDK 读写,位于 `<CLAUDE_CONFIG_DIR>/projects/<按 cwd 编码的目录>/<sessionId>.jsonl`。续接需要**相同 cwd 与相同 CLAUDE_CONFIG_DIR**。
- ucode 自己的数据全部在 `~/.config/ucode/`(`locks/`、`meta/`、`audit.jsonl`、`credentials`),**绝不写 `~/.claude`**。
  ucode 不解析、不写入 JSONL,会话列表与 mtime 都通过 SDK 的 `listSessions`/`getSessionInfo`/`forkSession` 取得。
- 互斥:
  1. 同一 sessionId 同时只允许一个 ucode 进程(锁文件含 pid 与启动时间,持有进程不存在即视为陈旧并回收)。
  2. 若会话 JSONL 的 mtime 在最近 N 秒(默认 15)内被修改**且不是 ucode 自己上次写完记录的值**,视为原版等程序正在用,拒绝并提示用 `--fork`。
  3. 原版 Claude Code **不会**检查 ucode 的锁,所以不要在 ucode 运行时用原版续接同一会话(互斥是单向的,见风险)。

## 测试

```bash
pnpm tsc --noEmit
pnpm test          # 单元 + 端到端(本地 mock Messages SSE 服务,临时 HOME;端到端较慢,约 5 分钟)
python3 scripts/tty-smoke.py   # 可选: 在伪终端里驱动 ucode,检查方向键/Tab/Esc/Ctrl+C/颜色/历史权限(假 key + mock,约 1 分钟)
```

测试从不使用真实 key;钥匙串测试使用独立 service 名 `ucode-test` 并在结束后删除。

## 已知限制(以 SDK 0.3.331 实测为准)

- **projects 目录编码**: 不只是 `/`→`-`。实测所有非字母数字字符(`.`、`_`、空格、中文…)都变成 `-`,且 cwd 先取 realpath
  (macOS 的 `/tmp` 实际为 `/private/tmp`)。ucode 不自己计算该路径,全部交给 SDK。
- **花费**: `total_cost_usd` 是会话累计值(续接时包含历史)。「本轮」花费 = 本次累计 − ucode 元数据里上次记录的累计;
  续接非 ucode 创建、且无元数据的会话时,首轮只显示累计。
- **新会话 id**: 通过 SDK 的 `sessionId` 选项预先指定 UUID,以便先加锁再运行。
- **SDK 会对 API 错误做指数退避重试**: mock 实测 401 要重试约 8 次、总计 100 秒以上才返回。可设
  `CLAUDE_CODE_MAX_RETRIES=0` 快速失败(测试里这么做)。ucode 默认保持 SDK 行为未改。真实 API 的表现**未验证**。
- 只读工具里含 WebFetch/WebSearch(按需求),它们并非严格意义的「无副作用」。
- SDK 启动时会向 `ANTHROPIC_BASE_URL` 发 `/api/hello` 之类的探测请求;自有网关需容忍 404。
- 活跃检测基于 mtime 的启发式判断,有窗口期漏判(对方 15 秒内没写入)。
- `security -i` 通过 stdin 传 key 避免出现在 `ps` 中,但 key 在 ucode 进程内存和 SDK 子进程环境变量中是明文(SDK 需要)。
- pid 复用可能导致陈旧锁被误判为存活(极小概率,拒绝而非误写,方向安全)。
- `ucode login` 的验证请求默认用 `claude-haiku-4-5`,可用 `UCODE_VERIFY_MODEL` 覆盖。
- 输入框是自写的行编辑器(Emacs 键位),没有 Vim 模式、Ctrl+R 搜索、`@` 文件引用、`!` shell 模式、轮中排队输入;轮运行期间键入的字符会被丢弃(不回显)。窗口缩放时输入框按新宽度重绘,但上方已输出的内容不会重排。`/resume` 的选择提示仍用 `readline`。
- 每轮以「流式输入」模式调用 SDK `query()`(为了 `interrupt()` 与 `getContextUsage()`);传给模型的提示若以 `/xxx` 开头,SDK 会把它当成自己的斜杠命令处理。
- 不支持流式输入、图片、MCP 管理界面等;配置(MCP/hooks/skills)由 SDK 按 settingSources 读取。

## TUI 手工验收(无需真 key,用本地 mock;**需要你亲眼确认**)

```bash
node test/mock-server.ts            # 终端 A: 打印形如 http://127.0.0.1:PORT
# 终端 B(换成上面的端口):
export HOME=$(mktemp -d) ANTHROPIC_API_KEY=sk-ant-fake UCODE_CREDENTIALS_BACKEND=file ANTHROPIC_BASE_URL=http://127.0.0.1:PORT
cd $(mktemp -d) && node ~/RustProjects/ucode/bin/ucode.mjs
```
1. 输入 `你好` → 流式回复,末尾出现暗色页脚(模型/会话/本轮/累计/上下文%)。
2. 输入 `/he` 按 Tab → 补全为 `/help`;输入 `/c` 回车 → 提示有多个匹配;输入 `/hlep` → 建议 `/help`。
3. 按 ↑ → 回溯上一条;`/exit` 后重新启动,↑ 仍能回溯(历史已持久化,`ls -l $HOME/.config/ucode/history` 应为 `-rw-------`)。
4. 输入 `TOOL:Bash 干活` → 出现权限菜单(框内是命令);↓ 再 ↑ 回到「1. 允许」,Enter 执行;再来一次按 Esc → 应拒绝。
5. 输入 `SLOW 慢`,看到「慢速开始」后按 Esc → 「已中断」且回到提示符;再试 Ctrl+C;轮中 2 秒内连按两次 Ctrl+C → 退出。
6. 空闲时输入几个字再 Ctrl+C → 清空;空行 Ctrl+C → 提示;2 秒内再按 → 退出。
7. `/clear` 后 `/resume`,选编号切回旧会话;`ucode sessions` 看分组与相对时间。
8. `NO_COLOR=1` 重跑 1~2 步 → 无颜色;`ucode sessions | cat` → 无颜色。
9. 终端缩窄、tmux 内、macOS Terminal/iTerm2 各试一次(未亲眼验证过不同终端的表现)。

## 用户验收的手工步骤(需要真实 key,**未验证**)

1. `ucode login`,粘贴真实 key(钥匙串可能弹授权框)。
2. 在某项目目录运行 `ucode -p "说 ok"`,记下输出末尾的会话 id。
3. 等 20 秒后 `claude --resume <id>`,确认能看到上文并继续一句,退出。
4. 回到 ucode: `ucode -r <id> -p "我们聊了什么"`,应能续接。
5. 冲突场景: 在原版里正在对话时立即 `ucode -r <id>` → 应拒绝并提示 `--fork`。
6. 额度/错误场景: 换一个无效 key 的 `ANTHROPIC_API_KEY=sk-ant-bad ucode -p hi` 观察提示与耗时。

## 许可

MIT 或 Apache-2.0 双协议,任选其一(见 `LICENSE-MIT`、`LICENSE-APACHE`)。
