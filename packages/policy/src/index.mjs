import { createEcpanPolicyHandler } from './handler.mjs';
import { providePolicyRemote } from './remote.mjs';
import { createPolicyService } from './service.mjs';
import { createPolicyStore, ECPAN_POLICY_DOMAIN } from './store.mjs';

export const name = 'ecpan-policy';

/**
 * 只声明 `im`：前置监听器必须挂在那条 waterfall 上，其余能力都是可选的
 * （`storageDomain` 缺失退化为内存，`imConnector` 只用于读原始 dispatch）。
 */
export const inject = ['im'];

const NO_STORAGE_NOTICE = '[ecpan-policy] storageDomain 不可用：策略仅保存在内存中，重启后丢失';

function usableStorageDomain(value) {
  return Boolean(value) && typeof value.open === 'function';
}

/**
 * 打开 `ecpan_policy` 域。任何失败都只降级，不抛：策略插件失载会让
 * 命令权限、群免 @、steer 门槛一起消失，而这条链路正是它唯一的防线。
 * @param {object} store - 策略存储。
 * @param {object} storageDomain - 官方存储域设施。
 * @param {object} logger - 诊断日志。
 */
async function attachStorage(store, storageDomain, logger) {
  try {
    const opened = await storageDomain.open(ECPAN_POLICY_DOMAIN);
    return await store.hydrate(opened);
  } catch (error) {
    logger?.warn?.('[ecpan-policy] 打开策略域失败，退化为内存存储', error);
    return 'memory';
  }
}

export async function apply(ctx) {
  const logger = ctx.logger;
  const store = createPolicyStore({ logger, now: () => new Date() });
  ctx.effect(() => () => store.close(), 'ecpan-policy storage');

  const storageDomain = ctx.get('storageDomain');
  if (usableStorageDomain(storageDomain)) {
    await attachStorage(store, storageDomain, logger);
  } else {
    logger?.warn?.(NO_STORAGE_NOTICE);
    // 存储域可能比本插件晚挂载：出现了再升级为 write-through，而不是一直内存。
    ctx.effect(() => {
      let cancelled = false;
      const pending = Promise.resolve(ctx.inject(['storageDomain'], async (scoped) => {
        if (cancelled) return;
        const late = scoped.get('storageDomain');
        if (!usableStorageDomain(late)) return;
        const backend = await attachStorage(store, late, logger);
        if (backend === 'storage') {
          scoped.effect(() => () => { store.detach(); }, 'ecpan-policy storage upgrade');
        }
      }));
      void pending.catch((error) => logger?.warn?.('[ecpan-policy] 策略存储升级失败', error));
      return () => { cancelled = true; };
    }, 'ecpan-policy storage upgrade');
  }

  const handler = createEcpanPolicyHandler({ ctx, store, logger });
  // `prepend` 把本监听器插到 waterfall 最前：命令必须在官方 session-commands
  // 之前被拒/被放行，否则后者会先执行（`dsh-im-session-commands/src/commands.ts:150-171`）。
  ctx.effect(() => ctx.on('im/message', handler, { prepend: true }), 'ecpan-policy im/message');

  const service = createPolicyService({
    store,
    logger,
    // 每次读取都取当前共享客户端：连接器晚装载或重连时无需另开连接。
    ecpanClient: () => {
      try { return ctx.get('ecpanClient'); } catch { return undefined; }
    },
  });
  try {
    await providePolicyRemote(ctx, service);
  } catch (error) {
    // 协议 peer 缺失或 Gateway 不接受本服务：面板会显示"Remote 未打通"，但
    // 策略本身照旧生效，`ctx.ecpanPolicy` 仍然可被 Host 侧代码调用。
    logger?.warn?.('[ecpan-policy] 未能注册 Remote，面板退化为只读提示', error);
    ctx.provide('ecpanPolicy', service);
  }
}

export { createEcpanPolicyHandler, POLICY_TEXTS } from './handler.mjs';
export { createPolicyService } from './service.mjs';
export {
  createDefaultPolicyRecord,
  mergePolicyRecord,
  normalizeChatKey,
  normalizeUserId,
  POLICY_MODES,
  publicPolicyRecord,
  resolvePolicy,
  validatePolicyPatch,
  validatePolicyRecord,
} from './policy.mjs';
export {
  createPolicyStore,
  ECPAN_POLICY_DOMAIN,
  ECPAN_POLICY_DOMAIN_NAME,
  ECPAN_POLICY_RECORD_VERSION,
  ECPAN_POLICY_STORE_VERSION,
  ecpanPolicyKey,
} from './store.mjs';
export { ECPAN_POLICY_REMOTE_METHODS } from './remote.mjs';
export { createDirectoryFacade, directoryChatKey } from './directory.mjs';
