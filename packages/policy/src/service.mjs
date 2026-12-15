import {
  normalizeChatKey,
  policyError,
  publicPolicyRecord,
  validatePolicyPatch,
} from './policy.mjs';

/**
 * `ctx.ecpanPolicy`：面板与其它 Host 插件唯一的读写入口。
 *
 * 五个方法都在这里做输入校验，非法输入抛带 `code` 的 `TypeError`，不静默丢弃：
 * 一个"看起来保存成功"的非法写入比报错危险得多。
 *
 * @param {{ store: object, version?: number }} options - 策略存储。
 */
export function createPolicyService({ store, version = 1 }) {
  function key(value) {
    return normalizeChatKey(value);
  }

  return {
    /** 读取一条聊天；未配置返回 null（调用方按 fail-closed 处理）。 */
    get(chatKey) {
      const record = store.get(key(chatKey));
      return record === null ? null : publicPolicyRecord(key(chatKey), record);
    },

    /** 写入一条聊天（新增或补丁合并），返回写入后的公开记录。 */
    async set(chatKey, patch) {
      const normalized = key(chatKey);
      validatePolicyPatch(patch);
      return store.set(normalized, patch);
    },

    /** 全部已配置聊天。 */
    list() {
      return store.list();
    },

    /** 删除一条聊天；`removed:false` 表示本来就没有。 */
    async remove(chatKey) {
      return store.remove(key(chatKey));
    },

    /** 只读诊断：后端、条数、损坏行。 */
    status() {
      const status = store.status();
      return { ...status, contractVersion: version };
    },
  };
}

export { policyError };
