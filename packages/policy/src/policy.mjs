/**
 * 云空间策略的纯校验与求值。
 *
 * 这个模块不碰 Cordis、不做 I/O，因此 Host、面板和单元测试共用同一份语义。
 * 失败一律向后兼容"拒绝"：没有记录、记录损坏、字段非法，都不会被当作放行。
 */

/** 一条聊天策略允许的模式。`allowlist` 是默认值，也是 fail-closed 的那一侧。 */
export const POLICY_MODES = Object.freeze(['allowlist', 'open']);

export const DEFAULT_POLICY_MODE = 'allowlist';

/** 一条聊天记录或一次补丁能带的全部字段。 */
export const POLICY_KEYS = Object.freeze([
  'mode',
  'users',
  'freeResponse',
  'steerRequiresCommand',
  'privateOnlyCommands',
]);

export const POLICY_BOOLEAN_KEYS = Object.freeze([
  'freeResponse',
  'steerRequiresCommand',
  'privateOnlyCommands',
]);

/** 与旧侧 `access-policy.mjs` 的 `ACCESS_POLICY_USER_ID_MAX_LENGTH` 相比收紧到 128，并按连接器约定限定字符集。 */
export const POLICY_USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
export const POLICY_MAX_USERS = 500;

/** 聊天键是官方 `ImChatKey`（`bot|<chat>`），允许 1–3 段，段内只接受标识符字符。 */
const CHAT_SEGMENT = /^[A-Za-z0-9_.:@-]{1,128}$/u;
const CHAT_KEY_MAX_LENGTH = 400;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

/** 带稳定 `code` 的策略错误：Host 调用方按 code 判别，绝不用 instanceof。 */
export function policyError(code, message) {
  return Object.assign(new TypeError(message), { code });
}

export function invalidPolicy(message) {
  return policyError('ecpan-policy-invalid', message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 规范化一个用户 ID。
 * @param {unknown} value - 面板或 Host 调用方给的值。
 * @returns {string} 校验后的 ID。
 * @throws {TypeError} `ecpan-policy-invalid`，字符集/长度不合法时。
 */
export function normalizeUserId(value) {
  if (typeof value !== 'string') {
    throw invalidPolicy('用户 ID 必须是字符串。');
  }
  const id = value.trim();
  if (!POLICY_USER_ID_PATTERN.test(id)) {
    throw invalidPolicy('用户 ID 只允许字母、数字、下划线与连字符，长度 1–128。');
  }
  return id;
}

/**
 * 规范化一个聊天键（官方 `ImChatKey`）。
 * @param {unknown} value - `message.chat.key` 或面板输入。
 * @returns {string} 校验后的聊天键。
 * @throws {TypeError} `ecpan-policy-invalid`，形状不合法时。
 */
export function normalizeChatKey(value) {
  if (typeof value !== 'string') {
    throw invalidPolicy('会话键必须是字符串。');
  }
  const key = value.trim();
  if (!key || key.length > CHAT_KEY_MAX_LENGTH || CONTROL_CHARACTERS.test(key)) {
    throw invalidPolicy(`会话键不能为空、包含控制字符或超过 ${CHAT_KEY_MAX_LENGTH} 个字符。`);
  }
  const segments = key.split('|');
  if (segments.length < 2 || segments.length > 3 || !segments.every((segment) => CHAT_SEGMENT.test(segment))) {
    throw invalidPolicy('会话键必须形如 `bot-xxx|u123` 或 `bot-xxx|g456`（2–3 段，段内只允许标识符字符）。');
  }
  return key;
}

function validateUserEntry(entry) {
  if (!isPlainObject(entry)) throw invalidPolicy('用户条目必须是对象。');
  const keys = Reflect.ownKeys(entry);
  if (keys.length !== 2 || !keys.includes('id') || !keys.includes('canExecuteCommands')) {
    throw invalidPolicy('用户条目必须且只能包含 id 与 canExecuteCommands。');
  }
  if (typeof entry.canExecuteCommands !== 'boolean') {
    throw invalidPolicy('canExecuteCommands 必须是布尔值。');
  }
  return Object.freeze({ id: normalizeUserId(entry.id), canExecuteCommands: entry.canExecuteCommands });
}

function validateUsers(value) {
  if (!Array.isArray(value)) throw invalidPolicy('users 必须是数组。');
  if (value.length > POLICY_MAX_USERS) throw invalidPolicy(`users 最多 ${POLICY_MAX_USERS} 条。`);
  const users = value.map(validateUserEntry);
  if (new Set(users.map((user) => user.id)).size !== users.length) {
    throw invalidPolicy('users 不能包含重复的用户 ID。');
  }
  return Object.freeze(users);
}

/** 一条全新聊天的默认记录：白名单模式 + 空名单 = 谁都不能执行命令、群内免 @ 关闭。 */
export function createDefaultPolicyRecord() {
  return Object.freeze({
    mode: DEFAULT_POLICY_MODE,
    users: Object.freeze([]),
    freeResponse: false,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  });
}

/**
 * 校验一份完整记录（存储行、Host 写入、面板提交共用）。
 * @param {unknown} input - 五字段对象。
 * @returns {object} 冻结的规范记录。
 * @throws {TypeError} `ecpan-policy-invalid`。
 */
export function validatePolicyRecord(input) {
  if (!isPlainObject(input)) throw invalidPolicy('策略记录必须是对象。');
  const keys = Reflect.ownKeys(input);
  if (keys.length !== POLICY_KEYS.length || !POLICY_KEYS.every((key) => keys.includes(key))) {
    throw invalidPolicy(`策略记录必须且只能包含 ${POLICY_KEYS.join('、')}。`);
  }
  if (!POLICY_MODES.includes(input.mode)) {
    throw invalidPolicy('mode 只能是 allowlist 或 open。');
  }
  for (const key of POLICY_BOOLEAN_KEYS) {
    if (typeof input[key] !== 'boolean') throw invalidPolicy(`${key} 必须是布尔值。`);
  }
  return Object.freeze({
    mode: input.mode,
    users: validateUsers(input.users),
    freeResponse: input.freeResponse,
    steerRequiresCommand: input.steerRequiresCommand,
    privateOnlyCommands: input.privateOnlyCommands,
  });
}

/**
 * 校验一次补丁：只允许五个已知字段的子集，值语义与完整记录一致。
 * @param {unknown} patch - 部分字段。
 * @returns {object} 只含被显式给出的字段。
 */
export function validatePolicyPatch(patch) {
  if (!isPlainObject(patch)) throw invalidPolicy('策略补丁必须是对象。');
  const keys = Reflect.ownKeys(patch);
  if (keys.length === 0) throw invalidPolicy('策略补丁至少需要一个字段。');
  const unknown = keys.filter((key) => typeof key !== 'string' || !POLICY_KEYS.includes(key));
  if (unknown.length > 0) {
    throw invalidPolicy(`策略补丁包含未知字段：${unknown.map(String).join('、')}。`);
  }
  const result = {};
  if (Object.hasOwn(patch, 'mode')) {
    if (!POLICY_MODES.includes(patch.mode)) throw invalidPolicy('mode 只能是 allowlist 或 open。');
    result.mode = patch.mode;
  }
  if (Object.hasOwn(patch, 'users')) result.users = validateUsers(patch.users);
  for (const key of POLICY_BOOLEAN_KEYS) {
    if (!Object.hasOwn(patch, key)) continue;
    if (typeof patch[key] !== 'boolean') throw invalidPolicy(`${key} 必须是布尔值。`);
    result[key] = patch[key];
  }
  return result;
}

/**
 * 合并一次补丁并重新做完整校验，保证磁盘上永远不会出现半条记录。
 * @param {object|null} current - 现有记录，不存在时用默认记录。
 * @param {object} patch - 已校验的补丁。
 * @returns {object} 冻结的新记录。
 */
export function mergePolicyRecord(current, patch) {
  const base = current ?? createDefaultPolicyRecord();
  return validatePolicyRecord({ ...base, ...patch });
}

/** 未配置任何策略时的求值结果：fail-closed。 */
export const POLICY_UNCONFIGURED = Object.freeze({
  configured: false,
  mode: DEFAULT_POLICY_MODE,
  allowedSender: false,
  canExecuteCommands: false,
  freeResponse: false,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

/**
 * 求值一条聊天对某个发送者的策略。
 *
 * - 命令权限永远需要显式 `canExecuteCommands: true`（两种模式下都 fail-closed，
 *   旧侧"开放模式的默认命令权限"字段本轮没有迁移，缺省即拒绝）。
 * - 群内免 @ 在 `open` 模式下对全部成员生效，在 `allowlist` 模式下只对名单内的人生效。
 * @param {object|null} record - 该聊天的记录。
 * @param {{ senderId?: unknown }} options - 发送者标识。
 * @returns {object} 冻结的求值结果。
 */
export function resolvePolicy(record, { senderId } = {}) {
  if (!record) return POLICY_UNCONFIGURED;
  const users = Array.isArray(record.users) ? record.users : [];
  const entry = typeof senderId === 'string'
    ? users.find((user) => user.id === senderId)
    : undefined;
  const allowedSender = entry !== undefined;
  const openMode = record.mode === 'open';
  return Object.freeze({
    configured: true,
    mode: openMode ? 'open' : DEFAULT_POLICY_MODE,
    allowedSender,
    canExecuteCommands: entry?.canExecuteCommands === true,
    freeResponse: record.freeResponse === true && (openMode || allowedSender),
    steerRequiresCommand: record.steerRequiresCommand === true,
    privateOnlyCommands: record.privateOnlyCommands === true,
  });
}

/** 面向面板/远端投影：记录 → 纯 JSON。 */
export function publicPolicyRecord(chatKey, record) {
  return {
    chatKey,
    mode: record.mode,
    users: record.users.map((user) => ({ id: user.id, canExecuteCommands: user.canExecuteCommands })),
    freeResponse: record.freeResponse,
    steerRequiresCommand: record.steerRequiresCommand,
    privateOnlyCommands: record.privateOnlyCommands,
  };
}
