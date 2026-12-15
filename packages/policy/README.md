# @tigaly/dsh-ecpan-policy

云空间（Ecpan）通道的**逐会话策略**插件：命令权限、群内免 @、steer 门槛；面板以「人白名单 + 群白名单」呈现，不要求用户理解会话键。

## 前置条件与装载顺序

1. DSH 桌面端 release line 必须满足 `engines.dsh`（当前 `^0.3.0-rc.2`）。
2. 安装相同 release line 的官方 `@deepseek-ai/dsh-im-bundle`，并启用 `@tigaly/dsh-im-connector-ecpan`。
3. 本机云空间桌面客户端必须已登录，并仅在本机 `127.0.0.1:9222` 开启 CDP。
4. 本包与连接器的 patch 行必须排在官方 `@deepseek-ai/dsh-im-bundle` **之后**；顺序错误会让命令权限失效，详见下文。

它补的是官方 IM 架构里明确缺的三件事：

| 缺口 | 官方为什么不够 | 本插件怎么补 |
|---|---|---|
| 逐聊天/逐用户命令权限 | `dsh-im-session-commands` 的 `allow/admins` 是插件行级配置，没有 per-chat 维度 | `im/message` 前置监听器：命中 `message.command` 时查该会话该用户的记录，拒绝则回一条中文文案并 `{kind:'handled'}` |
| 群内免 @ | `addressed = direct \|\| mentions.self` 在入库时硬编码，ecpan router 只处理 `addressed` | 同一监听器判定 `addressed === false` 且该会话 `freeResponse` 为真时，自行投递到 `conversation:<chatKey>` |
| 每聊的 steer 门槛 | `dispatch.delivery` 没有权限概念 | 同一条消息若本应按 `steer` 投递而发送者无命令权限、且该会话 `steerRequiresCommand` 为真，改投 `followup` |

三项以外**一律 `next()`**：普通消息、有权限的命令、未开启免 @ 的群消息都交回连接器的 router 与官方命令行插件，避免双 owner。

## 安装（由主 agent 执行）

```powershell
# 从 tgz 安装到 profile（不要在本包里跑 npm install 到 profile）
pnpm --dir $env:DSH_HOME\profiles\desktop add <path>\tigaly-dsh-ecpan-policy-0.1.1.tgz
# 重启 DSH 后确认这一行是 active：
#   im-connector-ecpan-policy
```

Remote 面板依赖：`@deepseek-ai/dsh-typert-protocol`（可选 peer）存在时，`ctx.ecpanPolicy` 才会作为 Remote 暴露给面板；缺失时策略照常生效，只是面板无法读写（见「已知缺口」）。

### 装载顺序（硬约束，装错等于命令权限失效）

本插件的命令拦截依赖「在 `im/message` 瀑布里排在官方 `im-session-commands` 之前」：

- cordis 的 `prepend` 实现是 `unshift`（`@deepseek-ai/cordis/lib/index.js:839,991`：`const method = options.prepend ? "unshift" : "push"`），即**最后注册的 prepend 监听器排在最前**；
- 官方命令插件 `im-session-commands` 同样用 `prepend` 注册（`@deepseek-ai/dsh-im-session-commands/src/index.ts:35-36`），并且命中内置命令（`/stop /clear /new /status /help` 与 passthrough）会**真的执行**并返回 `handled`（同包 `src/commands.ts:147-197`）——排在它之后的本插件再也看不到那条命令。
- 因此本包所在的行**必须排在同一 profile 的 `@deepseek-ai/dsh-im-bundle` 之后**：bundle 列表中本包排在 IM bundle 之后，`cordis.patch.yml` 只用 `insert` 追加、不改动、不重排官方行。这样本包的 apply 晚于 `im-session-commands`，它的 `unshift` 落在最前。
- **顺序反了的后果**（已被回归测试固定，不是口头声明）：无权限发送者的 `/new` 会被官方命令插件抢先执行，命令权限形同虚设。`test/plugin.test.mjs` 用一正一反两条用例锁住这件事——「slash 先装载、policy 后装载 ⇒ 中文拒绝且 slash 未执行」与「policy 早装载、slash 后装载 ⇒ `/new` 被执行（失败模式回归）」。
- **装后自检**：用一个没有命令权限的账号在私聊里发 `/new`，应收到中文拒绝文案；若命令被执行了，说明装载顺序反了。

#### 不要隔离 `im`

本行**不加** `isolate`，因为本插件 `inject: ['im']` 要的就是**默认作用域**里的 `im`。cordis 的 isolate 语义是「该名字只在下方插件的新标签组里解析，且**永不回落到外层作用域**，直到新作用域里有提供者，否则读取即抛」（`@deepseek-ai/cordis/lib/types/context.d.ts:72-90`）。

官方 `im` 行只隔离了 `http`（`isolate: { http: im }`），`im` 服务本身提供在默认作用域。一旦写成 `isolate: { im: im }`，本行就会去一个**没有 `im` 提供者**的空组里找，插件永远 `pending (waiting for service: im)`，策略一条都不会生效——这与装载顺序无关，改顺序救不回来。

这条约束由 `scripts/check-package.mjs` 静态断言：patch 内出现任何 `isolate:` 都会让 `npm run check` 失败。
- **兜底建议（本轮未做，需主 agent 决策）**：审计 §5.3/§8 P1 第 6 条建议把 `im-session-commands` 收成 `allow: 'admins'`。这条路不能直接照抄——`admins` 是插件级全局名单（`dsh-im-session-commands/src/config.ts:10-27`），留空会让**已被本插件授权的用户**也执行不了命令。要么同时维护一份全局 admins 名单，要么保持当前「按行序保证前置」的方案。本轮不动官方行配置，避免用兜底把功能一起关掉。

## 策略模型

一条记录按**聊天**维度保存，键是官方 `ImChatKey`（`message.chat.key`，形如 `bot-xxxx|u123456`）：

```json
{
  "mode": "allowlist",
  "users": [{ "id": "u123456", "canExecuteCommands": true }],
  "freeResponse": false,
  "steerRequiresCommand": true,
  "privateOnlyCommands": false
}
```

求值语义（**全部 fail-closed**，与旧 `access-policy.mjs` 的 `DENY_SCOPE` 同源）：

| 字段 | 语义 |
|---|---|
| 未配置 / 记录损坏 / 存储不可用 | 命令一律拒绝；不免 @；steer 不降级（按官方行为放行给 router） |
| `users[].canExecuteCommands` | 命令只有显式 `true` 才放行。两种模式下都不存在"默认允许"——旧侧的 `defaultCanExecuteCommands` 本轮没有迁移 |
| `mode: "allowlist"` | 群内免 @ 只对名单内成员生效 |
| `mode: "open"` | 群内免 @ 对该会话全部成员生效；命令仍需显式授权 |
| `freeResponse` | 群聊且 `addressed === false` 时是否自己搭话 |
| `steerRequiresCommand` | 是否只允许有命令权限的成员 `steer`。它**只降级、不创造投递**：作用对象是「本来就会发生投递」的两条路径——官方 router 接手的 `addressed` 消息，以及本插件在 `freeResponse` 打开时接手的未 @ 群消息；命中者改投 `followup`，不打断当前轮。`freeResponse` 关着的未 @ 群消息一律原样放行，门槛不会把它变成一次投递 |

#### 投递判据（一句话：先问"这条本来会不会投递"，再谈模式）

只有当这一条本来就会投递（`addressed` 或该群开了 `freeResponse`）时，才谈投递模式；否则一律 `next()`，交回官方链路（router 只接手 `addressed`）。

| `addressed` | 该群 `freeResponse` | 门槛 `steerRequiresCommand` | 发送者有命令权限 | 本插件行为 |
|---|---|---|---|---|
| 是 | 任意 | 关 | 任意 | `next()`（官方 router 按 `dispatch.delivery` 投递） |
| 是 | 任意 | 开 | 是 | `next()`（有权限，保持官方 steer） |
| 是 | 任意 | 开 | 否 | 投递 `followup`（降级，不打断当前轮） |
| 否 | 关 | 关 | 任意 | `next()`（无人处理，官方行为） |
| 否 | 关 | 开 | 是 | `next()`（门槛与权限都不创造投递） |
| 否 | 关 | 开 | 否 | `next()`（**D4 回归点**：不能凭空造投递） |
| 否 | 开 | 关 | 任意 | 投递 `steer`（按 `dispatch.delivery`） |
| 否 | 开 | 开 | 是 | 投递 `steer` |
| 否 | 开 | 开 | 否 | 投递 `followup`（免 @ 路径同样受门槛约束） |
| `privateOnlyCommands` | 群聊一律拒绝命令（含被授权用户） |

拒绝文案（简体中文）：

- 命令无权限：`你可以发送普通消息，但没有执行命令的权限。请联系管理员在「云空间策略」面板中，为当前会话开启你的命令权限后重试。`
- 命令仅限私聊：`该命令仅支持私聊使用，群聊里不会执行。请在与机器人的私聊中重试。`
- 策略不可用：`云空间策略数据不可用，已按安全默认拒绝本次操作。请检查 DSH 日志中的 ecpan-policy 记录后重试。`

## Host 服务 `ctx.ecpanPolicy`

| 方法 | 说明 |
|---|---|
| `get(chatKey)` | 一条记录，未配置返回 `null` |
| `set(chatKey, patch)` | 新增或补丁合并，返回写入后的记录 |
| `list()` | 全部已配置会话，按 `chatKey` 升序 |
| `remove(chatKey)` | `{ chatKey, removed }` |
| `status()` | `{ version, backend: 'storage'\|'memory', available, chats, damaged[], contractVersion }` |
| `directoryBots()` | 列出已连接机器人及仅有离线策略的历史机器人；含 `botId / satoriId / label / connected / ready` |
| `searchDirectory(botId, keyword, scope)` | 通过 `ctx.ecpanClient` 按人名/手机号搜索人，或按群名搜索群；返回可读 label、裸 id 和仅供内部写回的 chatKey |
| `resolveDirectory(botId, scope, ids)` | 通过 `userInfo` / `groupInfo` 把已保存裸 id 解析为可读 chip 名称 |

非法输入抛带 `code` 的 `TypeError`：`ecpan-policy-invalid`（用户 ID 只允许 `[A-Za-z0-9_-]{1,128}`、布尔字段强校验、`mode` 只能是两个值之一、未知字段直接拒绝）、`ecpan-policy-unavailable`（落盘失败）、`ecpan-policy-closed`。Remote 边界仅在 Gateway 调用时把它们转换为同 code 的 `RemoteError`，避免普通异常经过 Connection 后被折叠为 `gateway/internal`；Host 本地调用仍保留原 `TypeError` 语义。

## 存储

- 优先 `ctx.get('storageDomain')` 的 `ecpan_policy` 域（`version: 1`、`layout: 'per-record'`、一行一个聊天）。记录键是 `sha256("policy\0" + chatKey)`，因为 per-record 后端把键当路径段（与连接器 `memo-store.mjs` 同一约束）。
- 域不可用 / 打不开 / 单行损坏都**不会**抛到 IM 栈：前者退化为内存 Map（日志告警，重启丢失），后者只让该会话按 `policy-unavailable` 拒绝，`status().damaged` 会列出它。
- 存储域比本插件晚挂载时，`ctx.inject(['storageDomain'])` 会把后端升级为 write-through。

## 管理面板：人 + 群白名单

`src/client/` 注册在插件详情页的 `plugins.bundle.config` 槽位，key 为本包包名。页面只有「搜索关键字」输入框，**没有会话键或用户 id 输入框**：

1. **人白名单（私聊）**：按人名或手机号搜索；选中结果显示为「姓名（掩码手机号）」chip，可切换「仅对话 / 命令」或移除。旧私聊记录的全部 `users[]` 都展开显示；同一人出现在多条记录时标注可读的「所在私聊」，多人记录中删除一人只更新该项，绝不连带删除其他用户。
2. **群白名单**：按群名搜索；选中结果显示为群名 chip。点击群名进入该群的成员、免 @、steer 与仅私聊命令设置。
3. **群内人白名单**：同样按人名/手机号搜索，但只写当前群的 `users[]`。同一个人要在多个群生效，须进入各群分别添加；其私聊权限也独立。
4. 所有添加、移除、权限与开关修改都立即写回并重新读取。名称缺失时明确标注「未识别用户 / 未识别群」，不伪装成已解析名称。机器人离线时已保存 chips 仍可查看和移除，但不开放目录搜索。

### 搜索 → 选择 → 底层存储映射

| 面板动作 | Host 目录读取 | 底层写入 |
|---|---|---|
| 选择一个人加入「私聊」 | `searchDirectory(..., 'user')` → `provider.searchContacts({scope:'users'})`；无 provider 能力时回退同一 channel 的 `searchUsers` | `chatKey = satoriId + '|u' + userId`；该私聊记录的 `users[]` 中保存**不带 u 前缀**的 `userId`，默认 `canExecuteCommands:false` |
| 选择一个群 | `searchDirectory(..., 'group')` → `provider.searchContacts({scope:'groups'})`；可回退 `searchGroups` | `chatKey = satoriId + '|g' + groupId`；新增该群的默认全拒绝记录 |
| 在当前群选择一个人 | 同人搜索 | 忽略这个人搜索结果自带的私聊 chatKey，只把裸 `userId` 合并进**当前群记录**的 `users[]` |
| 面板重新打开 | `resolveDirectory` → `userInfo` / `groupInfo` | 只解析显示名，不改存储 |

这里的前缀是适配器 `satoriId`（`ecpan:<appId>`），**不是**连接器本地 `botId`。`src/directory.mjs` 是唯一的目录 id → `ImChatKey` 映射处；底层 `src/store.mjs`、`src/handler.mjs` 和消息拦截语义没有改动。

Remote 端点为 `ecpanPolicy/get|list|set|removeChat|status|directoryBots|searchDirectory|resolveDirectory`。客户端产物是手写的 `createTypertRemoteInfo(...)`（本包无 TS 源码，跑不了 Typert 生成器）。`removeChat` 是 Host `remove()` 的 wire 别名：`remove` 与 Cordis `Service.remove()` 保留名冲突，真实 ClientRemote 会拒绝挂载；新增目录方法不使用任何 Cordis 保留名。面板所有一元调用统一解包 `{ok:true,value}` / `{ok:false,error}`，不会把 Host 拒绝误当成功。目录与连接器业务错误在 Remote 边界转换成保留原 code 的 `RemoteError`。

## 已验证 / 未验证

**已验证**（`npm run check` 全绿，73 条用例）：

- 三项判定的全部分支（含「免 @ + steer 门槛」组合）、去重、组合变化重置、异常回退；
- 策略校验/store/service 往返、内存退化、write-through、单行损坏隔离；
- 真实 Cordis 下的装载、**「本行在 `im-session-commands` 之后装载 ⇒ 无权限命令被拒且官方命令插件不执行」及其反例**、卸载清理、`ctx.ecpanPolicy` provide、官方 `remoteMethods()` 能读到本包手写的原型标记；
- 最小但真实的双 Context Typert 环境：正式 `TypertRegistry + TypertGatewayService + ClientRemote`，经 Gateway 注册的真实 `/api` RPC interceptor 跑通八个端点；策略存储读写、目录搜索/名称解析、非法输入及目录失败的业务码跨线保留均有实跑断言；
- 面板渲染与交互（react-test-renderer）：人名/手机号与群名搜索、可读 chips、去重、↑↓/Enter/Escape、名称缺失标注、私聊/群/群内成员映射、同一人跨群分别授权、删除和开关立即写回；旧私聊多用户全部可见、权限独立，跨记录同 uid 与空旧记录的安全删除均有回归；以及真实 ClientRemote 接入后的 Host 写回和 `ok:false` 错误分支。
- 构建后的 `lib/client.js` 在 VM 中实际执行工厂并导出完整中英文典与八个端点；esbuild 的 `\uXXXX` 转义不会丢失中文。

**未验证**（真机项，需主 agent 执行）：

- **Desktop profile 内的浏览器页面**：本轮边界禁止装进 profile、禁止重启 DSH，因此没有改动或验收当前正在运行的桌面实例；上述结论来自正式 ClientRemote/Gateway 的最小真实环境，不是静态代码推断。
- **真实云空间目录**：worker 没有调用真实 CDP；搜索与名称解析使用 fake provider/channel 驱动正式 Remote 链路。真机名称与截图需主 agent 装机后复核。
- 真实云空间消息下的免 @ 投递、steer 降级效果；
- 存储域在真实介质上的键约束与重启恢复（单元测试用 fake 域模拟）。

## 目录

```
src/index.mjs        插件入口：注入 im、装载存储、注册前置监听、provide 服务
src/policy.mjs       纯校验与求值（无 I/O、无 Cordis）
src/store.mjs        ecpan_policy 域 + 内存退化
src/handler.mjs      im/message 前置判定与免 @ / steer 投递
src/service.mjs      ctx.ecpanPolicy 的策略读写与目录方法
src/directory.mjs    共享客户端的人/群搜索、名称解析与内部 chatKey 映射
src/remote.mjs       Typert Remote 绑定（可选，运行时动态 import）
src/client/          面板、字典、手写 Remote 产物
test/                node --test，73 条
```
