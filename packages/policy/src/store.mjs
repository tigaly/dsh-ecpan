import { createHash } from 'node:crypto';
import {
  createDefaultPolicyRecord,
  invalidPolicy,
  mergePolicyRecord,
  normalizeChatKey,
  policyError,
  publicPolicyRecord,
  resolvePolicy,
  validatePolicyPatch,
  validatePolicyRecord,
} from './policy.mjs';

/**
 * 云空间策略存储（`ecpan_policy` 域）。
 *
 * 语义全部在内存里做，域只是write-through 的落地：内存 Map 是唯一读取源，
 * 所以即使介质里某一行坏掉，也只影响那一行（该会话按 `policy-unavailable`
 * 拒绝），不会让整个插件或整条 IM 栈失载。
 *
 * 键必须是 `[a-zA-Z0-9_-]+`（per-record 后端把键当路径段），因此用 sha256，
 * 原始 `chatKey` 留在记录里；这与连接器 `memo-store.mjs` 的约束同源。
 */

export const ECPAN_POLICY_DOMAIN_NAME = 'ecpan_policy';
export const ECPAN_POLICY_RECORD_VERSION = 1;
export const ECPAN_POLICY_STORE_VERSION = 1;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unsupported(kind) {
  return Object.assign(new TypeError(`Unsupported Ecpan policy ${kind} record.`), {
    code: 'ecpan-policy-invalid',
  });
}

function policyRowParse(value) {
  if (!isPlainObject(value) || value.version !== ECPAN_POLICY_RECORD_VERSION) throw unsupported('policy');
  const chatKey = normalizeChatKey(value.chatKey);
  const record = recordOfRow(value);
  if (typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) {
    throw unsupported('policy');
  }
  return {
    version: ECPAN_POLICY_RECORD_VERSION,
    chatKey,
    ...publicPolicyRecord(chatKey, record),
    updatedAt: value.updatedAt,
  };
}

/** 从一行存储里取出五字段记录；行上的 version/chatKey/updatedAt 不属于记录本身。 */
function recordOfRow(row) {
  return validatePolicyRecord({
    mode: row.mode,
    users: row.users,
    freeResponse: row.freeResponse,
    steerRequiresCommand: row.steerRequiresCommand,
    privateOnlyCommands: row.privateOnlyCommands,
  });
}

function metaParse(value) {
  if (!isPlainObject(value) || value.version !== ECPAN_POLICY_STORE_VERSION) throw unsupported('meta');
  return { version: ECPAN_POLICY_STORE_VERSION, updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null };
}

function recordSchema(parse) {
  return Object.freeze({
    parse,
    safeParse(value) {
      try {
        return { success: true, data: parse(value) };
      } catch (error) {
        return { success: false, error };
      }
    },
  });
}

/**
 * `ecpan_policy` 域的形状。
 *
 * `global` 只是为了让不支持"无 global 文档"的后端也能打开同一个单元（值本身不承载语义）；
 * 真正的内容全在 `policy` 表里，一行一个聊天。
 */
export const ECPAN_POLICY_DOMAIN = Object.freeze({
  name: ECPAN_POLICY_DOMAIN_NAME,
  version: ECPAN_POLICY_STORE_VERSION,
  layout: 'per-record',
  global: Object.freeze({
    schema: recordSchema(metaParse),
    initial: Object.freeze({ version: ECPAN_POLICY_STORE_VERSION, updatedAt: null }),
  }),
  tables: Object.freeze({
    policy: Object.freeze({ valueSchema: recordSchema(policyRowParse) }),
  }),
});

/** 一个聊天的记录键。 */
export function ecpanPolicyKey(chatKey) {
  return createHash('sha256').update(`policy\u0000${normalizeChatKey(chatKey)}`).digest('hex');
}

function storageUnavailable(error) {
  return Object.assign(new Error('Ecpan policy storage is unavailable.', { cause: error }), {
    code: 'ecpan-policy-unavailable',
  });
}

/**
 * 创建一个策略存储。
 *
 * 先以内存为唯一后端，`hydrate(domain)` 成功后把后续写入改为 write-through。
 * 这样"storageDomain 不存在"是一条正常路径，而不是异常路径。
 * @param {{ logger?: object, now?: () => Date }} options - 诊断日志与时钟。
 */
export function createPolicyStore({ logger, now = () => new Date() } = {}) {
  /** @type {Map<string, object>} 规范记录，键为 chatKey。 */
  const records = new Map();
  /** 介质里读不出来 / 校验不过的会话：按 `policy-unavailable` 拒绝，绝不猜。 */
  const damaged = new Map();
  let domain = null;
  let domainTable = null;
  let closed = false;

  function assertOpen() {
    if (closed) throw policyError('ecpan-policy-closed', '云空间策略存储已关闭。');
  }

  function backend() {
    return domain === null ? 'memory' : 'storage';
  }

  async function loadRow(row) {
    const chatKey = normalizeChatKey(row.chatKey);
    const record = recordOfRow(row);
    records.set(chatKey, record);
    damaged.delete(chatKey);
  }

  /**
   * 把介质里的记录读进内存，并把之后的写入改为 write-through。
   *
   * 单行损坏只影响该行：记入 `damaged` 并告警，其它会话照常。
   * @param {object} opened - 已打开的 `ecpan_policy` 域句柄。
   */
  async function hydrate(opened) {
    const table = opened.table('policy');
    records.clear();
    damaged.clear();
    let rows = [];
    try {
      rows = [...table.entries()].map(([, value]) => value);
    } catch (error) {
      logger?.warn?.('[ecpan-policy] 读取策略域失败，全部会话按 policy-unavailable 拒绝', error);
      throw storageUnavailable(error);
    }
    for (const row of rows) {
      try {
        await loadRow(row);
      } catch (error) {
        const chatKey = isPlainObject(row) && typeof row.chatKey === 'string' ? row.chatKey : '<unknown>';
        damaged.set(chatKey, error);
        logger?.warn?.(`[ecpan-policy] 会话 ${chatKey} 的策略数据损坏，该会话按 policy-unavailable 拒绝`, error);
      }
    }
    domain = opened;
    domainTable = table;
  }

  /** 记录一次纯内存写入的结果，供测试与 `status()` 观察。 */
  async function persist(chatKey, record) {
    records.set(chatKey, record);
    damaged.delete(chatKey);
    if (domainTable === null) return;
    const row = {
      version: ECPAN_POLICY_RECORD_VERSION,
      ...publicPolicyRecord(chatKey, record),
      updatedAt: now().toISOString(),
    };
    try {
      await domainTable.put(ecpanPolicyKey(chatKey), row);
    } catch (error) {
      // 内存已经更新；把失败显式抛给调用方，让它知道"面板显示成功≠已落盘"。
      throw storageUnavailable(error);
    }
  }

  return {
    get backend() { return backend(); },
    get available() { return !closed; },

    /** 打开域并载入。null/不可用句柄按"仍在内存模式"处理，不抛错。 */
    async hydrate(opened) {
      if (opened === null || opened === undefined) return 'memory';
      try {
        await hydrate(opened);
        return 'storage';
      } catch (error) {
        logger?.warn?.('[ecpan-policy] 策略域不可用，退化为内存存储', error);
        return 'memory';
      }
    },

    /**
     * 读取一条聊天的记录。
     * @param {unknown} chatKey - 官方聊天键。
     * @returns {object|null} 冻结记录，或 null。
     */
    get(chatKey) {
      assertOpen();
      return records.get(normalizeChatKey(chatKey)) ?? null;
    },

    /** 全部已配置会话，`chatKey` 升序，便于面板稳定渲染。 */
    list() {
      assertOpen();
      return [...records.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([chatKey, record]) => publicPolicyRecord(chatKey, record));
    },

    /**
     * 写入一条聊天（新增或补丁合并）。
     * @param {unknown} chatKey - 官方聊天键。
     * @param {unknown} patch - 部分字段。
     * @returns {Promise<object>} 写入后的公开记录。
     * @throws {TypeError} `ecpan-policy-invalid` / `ecpan-policy-unavailable`。
     */
    async set(chatKey, patch) {
      assertOpen();
      const key = normalizeChatKey(chatKey);
      const validated = validatePolicyPatch(patch);
      const record = mergePolicyRecord(records.get(key) ?? null, validated);
      await persist(key, record);
      return publicPolicyRecord(key, record);
    },

    /**
     * 删除一条聊天。
     * @param {unknown} chatKey - 官方聊天键。
     * @returns {Promise<{ chatKey: string, removed: boolean }>} 删除结果。
     */
    async remove(chatKey) {
      assertOpen();
      const key = normalizeChatKey(chatKey);
      const existed = records.delete(key);
      damaged.delete(key);
      if (domainTable !== null) {
        try {
          await domainTable.delete(ecpanPolicyKey(key));
        } catch (error) {
          throw storageUnavailable(error);
        }
      }
      return { chatKey: key, removed: existed };
    },

    /**
     * 供消息处理使用的求值入口。
     *
     * 记录损坏或存储不可用时返回 `{ unavailable: true }`，由调用方按 fail-closed 处理。
     * @param {unknown} chatKey - 官方聊天键。
     * @param {unknown} senderId - 发送者平台 ID。
     */
    async resolve(chatKey, senderId) {
      assertOpen();
      let key;
      try {
        key = normalizeChatKey(chatKey);
      } catch {
        return { unavailable: true, reason: 'policy-unavailable' };
      }
      if (damaged.has(key)) return { unavailable: true, reason: 'policy-unavailable' };
      const record = records.get(key) ?? null;
      return resolvePolicy(record, { senderId });
    },

    /** 面板/诊断投影；永不抛错，打不开存储也是一种状态。 */
    status() {
      return {
        version: ECPAN_POLICY_STORE_VERSION,
        backend: backend(),
        available: !closed && domain !== null,
        chats: records.size,
        damaged: [...damaged.keys()],
      };
    },

    /** 解绑域句柄（不改动已读入的记录）。 */
    detach() {
      domain = null;
      domainTable = null;
    },

    async close() {
      if (closed) return;
      closed = true;
      const opened = domain;
      domain = null;
      domainTable = null;
      try {
        await opened?.close?.();
      } catch (error) {
        logger?.warn?.('[ecpan-policy] 关闭策略域失败', error);
      }
    },
  };
}

/** 给面板用的默认记录（新增会话时的初始值）。 */
export { createDefaultPolicyRecord };
export { invalidPolicy };
