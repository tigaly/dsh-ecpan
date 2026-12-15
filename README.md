# dsh-ecpan — 云空间（Ecpan）官方连接器三件套

把**本机已登录的云空间桌面客户端**接入 DeepSeek Harness 官方 IM 架构：消息机器人、白名单/命令权限、云内容（个人/群空间、知识库、协作文档、WPS）。

一套**只持有一条 IM 连接**的实现：官方连接器持有页面连接，策略与云内容作为其上的插件复用它。

## 包

| 包 | 作用 |
|---|---|
| [`@tigaly/dsh-im-connector-ecpan`](packages/connector) | 官方 IM 平台连接器（Satori adapter + SafeImConnector + `ecpanMessaging` + `ecpanClient`） |
| [`@tigaly/dsh-ecpan-policy`](packages/policy) | 前置 `im/message` 策略：逐聊天命令权限、群免 @、steer 门槛 + 管理面板 |
| [`@tigaly/dsh-ecpan-cloud`](packages/cloud) | 云内容：个人/群空间、知识库、协作文档、WPS、Grant/Audit、账号代际（底座已 vendored inline） |

## 前置条件（缺一不可）

1. **DSH 桌面端**，release line 与各包 `engines.dsh` 匹配（当前 `^0.3.0-rc.2`）。
2. 官方 **`@deepseek-ai/dsh-im-bundle`**（同 release line）。
3. **本机已登录的云空间桌面客户端**，且本机 CDP 9222 可达。**没有它，整套不可用**——这不是云端 API 包装，是驱动你本机那个已登录的客户端。
4. Node ≥ 22.19。

## 安装

```powershell
pnpm add @tigaly/dsh-im-connector-ecpan @tigaly/dsh-ecpan-policy @tigaly/dsh-ecpan-cloud
```

或从 [Releases](../../releases) 下载对应 tgz。

## 装载顺序（硬约束）

在 profile 的 bundle 列表里，**本三件套的 patch 行必须排在官方 `@deepseek-ai/dsh-im-bundle` 之后**：

```
... 
@deepseek-ai/dsh-im-bundle      # 官方 IM 行（含 im-session-commands，prepend 且会执行内置命令）
@tigaly/dsh-im-connector-ecpan  # 接管 ecpan 平台
@tigaly/dsh-ecpan-policy        # 前置策略（必须晚于 im-bundle，否则命令权限失效）
@tigaly/dsh-ecpan-cloud         # 云内容（复用 ecpanClient）
```

理由：cordis 的 `prepend` 是 `unshift`（后注册者排最前），官方 `im-session-commands` 也 prepend 且命中内置命令即执行。策略插件若早于它装载，`/new` 之类会被官方直接执行、权限判定失效。policy 的 patch **不得**带任何 `isolate`（`im` 在默认作用域，隔离会让它永远 pending）。

## 安全边界

- 白名单 fail-closed：Bots 页对 ecpan 选「所有人」会被 Host 侧 `SafeImConnector` 拒绝。
- 云内容 Grant/Audit：账号代际 `accountEpoch` 全局单调 + `cloudSubject` 精确匹配；换号不复活旧 Grant、不跨 bot 迁移；A→B→A 报 `GRANT_ACCOUNT_CHANGED`。
- 凭据只存 Host credential store，不进任何发布物。

## 许可证

MIT。云底座 vendored 自 `@ecpan/cloud-*`（见 `packages/cloud/vendor/ecpan-cloud/VENDORED.md`）。
