# ucode

基于 Claude Agent SDK 构建的命令行工具(P0 原型)。使用你自己的 Anthropic API key(BYOK),
与原版 Claude Code 共享同一份会话。

> ucode 不是 Claude Code,也不冒充它:只使用官方 `@anthropic-ai/claude-agent-sdk` 的公开 API,
> 保持 SDK 默认行为(入口标识、请求头、User-Agent 均不改写),**只支持 API key,不接入订阅 OAuth 登录**。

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
ucode sessions               # 当前目录的会话(id、最后修改时间、首条消息前 40 字),时间倒序
ucode -r <id>                # 续接  (--resume)
ucode --continue             # 续接当前目录最近的会话
ucode --fork <id>            # 分叉成新会话后继续
ucode --config-dir <dir>     # 覆盖 CLAUDE_CONFIG_DIR(默认 ~/.claude)
ucode --allow-tools Bash,Edit -p "..."   # 非交互模式放行的工具
ucode --active-window 30     # 「其他程序正在使用」的判定窗口秒数(默认 15;也可用 UCODE_ACTIVE_WINDOW_SECS)
```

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
pnpm test          # 单元 + 端到端(本地 mock Messages SSE 服务,临时 HOME;端到端较慢,约 5~10 分钟)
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
- 交互模式无历史编辑/多行输入/斜杠命令(仅 `/exit`),Ctrl+C 中断当前轮。
- 不支持流式输入、图片、MCP 管理界面等;配置(MCP/hooks/skills)由 SDK 按 settingSources 读取。

## 用户验收的手工步骤(需要真实 key,**未验证**)

1. `ucode login`,粘贴真实 key(钥匙串可能弹授权框)。
2. 在某项目目录运行 `ucode -p "说 ok"`,记下输出末尾的会话 id。
3. 等 20 秒后 `claude --resume <id>`,确认能看到上文并继续一句,退出。
4. 回到 ucode: `ucode -r <id> -p "我们聊了什么"`,应能续接。
5. 冲突场景: 在原版里正在对话时立即 `ucode -r <id>` → 应拒绝并提示 `--fork`。
6. 额度/错误场景: 换一个无效 key 的 `ANTHROPIC_API_KEY=sk-ant-bad ucode -p hi` 观察提示与耗时。
