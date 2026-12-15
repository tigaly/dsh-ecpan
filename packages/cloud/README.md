# @tigaly/dsh-ecpan-cloud

云空间（Ecpan）云内容能力，作为**独立账号层插件**运行在 DeepSeek Harness 上。本包自己携带云底座、创建云 transport 并管理本地 artifact；运行时不需要旧 `@xmanrui/dsh-im`。

- 插件名：`ecpan-cloud`
- 注入：`inject: ['ecpanClient']`
- 提供：`ctx.ecpanCloud`（授权、审计、Grant 与内容门面）
- 提供：`ctx.ecpanCloudTransport`（本插件自持有的只读云适配器门面）
- 运行环境：Node >= 22.19，`engines.dsh = ^0.3.0-rc.2`

## 前置条件与装载顺序

1. DSH 桌面端 release line 必须满足 `engines.dsh`（当前 `^0.3.0-rc.2`）。
2. 安装相同 release line 的官方 `@deepseek-ai/dsh-im-bundle`，以及提供 `ctx.ecpanClient` 的 `@tigaly/dsh-im-connector-ecpan`。
3. 本机云空间桌面客户端必须已登录，并仅在本机 `127.0.0.1:9222` 开启 CDP。
4. 连接器与 `@tigaly/dsh-ecpan-policy` 的 patch 行必须排在官方 `@deepseek-ai/dsh-im-bundle` **之后**。

## 连接与身份边界

1. **官方 IM 生命周期只有 owner**：只读取 `ctx.ecpanClient` 的 `list()` / `get(botId)` / `status()` / `subscribe()`，不构造 `EcpanChannel`，不调用其 `connect/start/stop/close`，不增加消息 binding。
2. **云 pool 由本插件持有**：`transport-provider.mjs` 在本机 `127.0.0.1:9222` 上 lazy 创建 `CdpTargetPool`，使用 vendored adapter 的 `im/portal/wps` targetOptions 做只读求值；卸载时关闭 adapter 与 pool。它不接管官方 IM 的消息订阅或生命周期。
3. **每次调用重读 live handle**：`accountResolver` 并行读取 portal Cookie 身份与官方 channel 的 `readIdentity()`，二者都必须等于当前 `cloudSubject`，否则 `ACCOUNT_MISMATCH`。无连接、无身份、多 bot 未指定、pool 已关闭都具名失败。
4. **不做静默兜底**：不可用时不返回空列表或伪造下载回执；错误保留稳定 `code` 与必要的 `reason`。

## 独立性与 vendored 底座

`vendor/ecpan-cloud/` 包含 contract、core、adapter 三包的完整 `src/` 与原始清单。包间引用已改为可移植相对路径，esbuild 将运行时代码内联到 `lib/index.js`，根包没有 runtime `dependencies`，也没有指向本机目录的 `file:` 依赖。来源快照与改动说明见 `vendor/ecpan-cloud/VENDORED.md`。

因此，发布 tgz 在**没有 `node_modules`** 的目录中也能直接：

```js
const plugin = await import('./lib/index.js');
```

仍需要的宿主能力是官方连接器发布的 `ctx.ecpanClient`；它是身份与受限 IM channel 的来源，不是旧 `dsh-im` runtime。

## 快速使用

```js
export const inject = ['ecpanCloud'];

export async function apply(ctx) {
  const call = {
    auth: { kind: 'service', callerId: 'plugin:my-consumer', grantId },
    requestId: crypto.randomUUID(),
    reason: '列出我的个人空间',
  };
  const env = await ctx.ecpanCloud.drive.list(call, {
    providerId: 'bot-xxxx',          // 也接受旧的 botId 别名
    actor: 'u1234567',               // 必须等于当前 cloudSubject
    parentId: -2,
    page: 1,
  });
}
```

## 能力面

| 类别 | 已实现（只读） | 显式未做 |
|---|---|---|
| 通讯录 | `contacts.search` `contacts.get` | — |
| 个人空间 | `drive.list/info/parents/capacity/read/download` | upload、delete |
| 群空间 | `groups.list/listFiles/listDirectories/path/getPath/getFile/read/download` | 写、删 |
| 协作 | `collaboration.list/permissions/info/read/download` | `share` `revokeShare` `deliverShare` |
| WPS | `readWord` `listExcelSheets` `readExcel` `waitForPersistence` | `appendWord` `writeExcelCell` `save` |
| 知识库 | `knowledge.roots/search/read` | — |
| 本地 artifact | `artifacts.renew/release` | 跨进程租约持久化 |

显式未做能力仍保留同名函数，并抛 `ecpan-cloud-capability-not-implemented`。`ctx.ecpanCloud.capabilityReport()` 返回运行时的「已实现 / 当前不可用 / 未做」三张清单。

### 下载与 artifact

- `download.allowedHosts` 是非空精确主机白名单；每一跳都强制 HTTPS、禁止 userinfo、限制重定向。
- 默认 50MiB，Service 硬上限 120MiB；支持 MD5/SHA-256 与 Content-Type 校验。
- 文件只能落在 `ECPAN_DOWNLOAD_TEMP_DIR` 指定的受控根内；签名 URL 与 groupToken 不进入 envelope、审计或公开 transport。
- 成功下载注册带 SHA-256 revision 的 artifact/citation，租约绑定 `providerId + cloudSubject + accountEpoch`。换账号代际不能续租；release/close 删除本地文件。

## 账号代际与授权

- 持久化 `{accountEpoch, epochAccountId}`，全局单调递增；A→B→A 后旧 Grant 必须 `GRANT_ACCOUNT_CHANGED`。
- Grant 同时绑定 `providerId`、`cloudSubject`、`accountEpoch` 与结构化资源；所有读取经过域开关、精确 Grant、限流和 started/success（或 deny）审计。
- 老 Grant（无 `cloudSubject`）一律停用并进入 `needs-account-confirmation`，绝不用当前账号静默回填。
- 仅支持 Service Grant 轨。IM Turn 证明材料不在账号层插件内，故 fail-closed 为 `ecpan-cloud-capability-not-implemented`。

完整契约见 `docs/CONTRACT.md`。

## 数据目录

默认 `<DSH_HOME>/integrations/dsh-ecpan/cloud-next`，可用 `ECPAN_CLOUD_DATA_DIR` 或插件配置 `dataDir` 覆盖。默认不使用旧 `integrations/dsh-ecpan/cloud`，避免并存期间双写；旧目录迁入仍需人工确认账号。

## 开发与发布检查

```powershell
npm install
npm run check     # build + 全量 node:test + manifest/bundle 自检
npm pack          # 生成可发布 tgz；本任务不执行 npm publish / git push
```

测试与打包临时产物使用隔离卷 `N:\`。测试包含真实 `npm pack`、解包到无 `node_modules` 目录并导入 `lib/index.js` 的验收。

## 尚未纳入本包

- 管理面 RPC channel 与 Web 插件详情页面板。
- IM Turn 授权轨、云内容写入、分享与投递。
- 真实客户端/CDP 的装机验收由主 agent 统一执行；单元测试不触碰真实消息、真实 CDP 或 DSH profile。
