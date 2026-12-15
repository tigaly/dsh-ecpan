import {
  invalidPolicy,
  normalizeChatKey,
  normalizeUserId,
  policyError,
} from './policy.mjs';

export const DIRECTORY_SCOPES = Object.freeze(['user', 'group']);
export const DIRECTORY_MAX_IDS = 60;
export const DIRECTORY_MAX_RESULTS = 20;
/** 目录关键字上限，按 Unicode code point 计数（emoji 等代理对算 1 个字符）。 */
export const DIRECTORY_KEYWORD_MAX = 128;

/** 不可见字符：C0/C1 控制符、软连字符、零宽字符、双向控制符、BOM。 */
const KEYWORD_INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/gu;
/** 半角空白之外的空白（含 NBSP、全角空格、各种窄空格）。 */
const KEYWORD_SPACE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/gu;
/** 全角数字 ０-９：中文输入法处于全角态时手机号会整段变成全角，语义与半角完全相同。 */
const KEYWORD_FULLWIDTH_DIGIT = /[\uFF10-\uFF19]/gu;
const MAX_INFLIGHT_SEARCHES = 64;

/**
 * 归一化目录搜索关键字。
 *
 * 只做“不改变语义”的折叠：去掉不可见字符、把各种空白折成一个半角空格、把全角数字
 * 转成半角、去掉首尾空白。刻意**不**做 NFKC/大小写折叠或用全角标点替换——群名里的
 * 全角括号是名字的一部分，替换会让本来能命中的关键字搜不到。
 *
 * @param {unknown} value - 面板或 Host 调用方给的关键字。
 * @returns {string} 归一化后的关键字；空串表示调用方没给有效关键字。
 * @throws {TypeError} `ecpan-policy-invalid`：非字符串，或归一化后超过 128 个 code point。
 */
export function normalizeDirectoryKeyword(value) {
  if (typeof value !== 'string') throw invalidPolicy('目录搜索关键字必须是字符串。');
  let keyword = value
    .replace(KEYWORD_INVISIBLE, '')
    .replace(KEYWORD_SPACE, ' ')
    .replace(KEYWORD_FULLWIDTH_DIGIT, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0))
    .replace(/\s+/gu, ' ')
    .trim();
  // 纯数字（夹空白）按整段数字处理：手机号常被粘贴成 `138 0000 0000`，空白只是分隔符，
  // 留着会让目录按带空格的字符串匹配而搜不到；姓名/群名里的空格则是有意义的。
  if (/^\+?[\d ]+$/u.test(keyword)) keyword = keyword.replace(/ /gu, '');
  if ([...keyword].length > DIRECTORY_KEYWORD_MAX) {
    throw invalidPolicy(`目录搜索关键字不能超过 ${DIRECTORY_KEYWORD_MAX} 个字符。`);
  }
  return keyword;
}

function text(value, maximum = 512) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  const result = String(value).trim();
  return result ? result.slice(0, maximum) : null;
}

function maskMobile(value) {
  const digits = String(value ?? '').replace(/\D/gu, '');
  return digits.length >= 7 ? `${digits.slice(0, 3)}****${digits.slice(-4)}` : null;
}

function directoryId(value, scope = 'user') {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (scope === 'user') return normalizeUserId(id);
  // 与旧 dsh-im 一致：目录偶尔返回 g<数字>，存储始终使用裸 groupId。
  const normalized = typeof id === 'string' ? id.trim().replace(/^g(?=\d)/u, '') : id;
  if (typeof normalized !== 'string' || !normalized) throw invalidPolicy('群 ID 必须是非空字符串或安全整数。');
  normalizeChatKey(`ecpan:directory|g${normalized}`);
  return normalized;
}

export function normalizeDirectoryScope(value) {
  if (!DIRECTORY_SCOPES.includes(value)) {
    throw invalidPolicy('目录范围只能是 user 或 group。');
  }
  return value;
}

/**
 * 目录裸 id 到官方 ImChatKey 的唯一映射。
 *
 * `satoriId` 是适配器 id（ecpan:<appId>），不是连接器本地 botId；消息里的
 * `message.chat.key` 使用前者。私聊会话 id 为 u + uid，群会话 id 为 g + groupId，
 * 而 users[] 中始终保存不带 u 前缀的 uid。
 */
export function directoryChatKey(satoriId, scope, id) {
  const normalizedScope = normalizeDirectoryScope(scope);
  if (typeof satoriId !== 'string' || !satoriId.trim()) {
    throw invalidPolicy('目录映射需要非空的 satoriId。');
  }
  const prefix = normalizedScope === 'user' ? 'u' : 'g';
  return normalizeChatKey(`${satoriId.trim()}|${prefix}${directoryId(id, normalizedScope)}`);
}

function publicContact(raw, scope, satoriId) {
  const id = directoryId(raw?.userId ?? raw?.uid ?? raw?.groupId, scope);
  const name = text(raw?.name ?? raw?.groupName);
  const deptName = text(raw?.deptName ?? raw?.deptAllPath);
  const memberCount = Number.isSafeInteger(Number(raw?.memberCount)) && raw?.memberCount !== null
    ? Number(raw.memberCount) : null;
  const mobile = maskMobile(raw?.mobile);
  let supplied = text(raw?.base ?? raw?.label);
  // provider.searchContacts 的 label 已附带部门；chips 只保留身份，部门单独一行。
  if (raw?.base == null && deptName && supplied?.endsWith(` · ${deptName}`)) {
    supplied = supplied.slice(0, -(` · ${deptName}`).length);
  }
  const generated = name && mobile ? `${name}（${mobile}）` : (name ?? mobile);
  return {
    id,
    kind: scope,
    name,
    label: supplied ?? generated ?? id,
    deptName,
    memberCount,
    chatKey: directoryChatKey(satoriId, scope, id),
  };
}

function unavailable(message, cause) {
  const error = policyError('ecpan-policy-directory-unavailable', message);
  if (cause !== undefined) error.cause = cause;
  return error;
}

function unknownBot(botId) {
  return policyError('ecpan-policy-unknown-bot', `未找到云空间机器人 ${botId}。`);
}

function validSearchResult(result) {
  return result !== null && typeof result === 'object' && Array.isArray(result.contacts)
    && typeof result.complete === 'boolean' && typeof result.hasMore === 'boolean'
    && result.complete === !result.hasMore;
}

/**
 * 对 ctx.ecpanClient 的只读适配。没有已连接客户端时明确报错，绝不另开 CDP。
 * 所有返回的联系人都是可序列化 DTO，并带内部映射用的 chatKey；面板只展示 label。
 */
export function createDirectoryFacade({ client, logger } = {}) {
  /** 归一化 (bot, scope, keyword) 键 → 仍在飞的搜索。相同关键字并发只打一次目录。 */
  const inFlight = new Map();

  function currentClient() {
    try {
      return typeof client === 'function' ? client() : client;
    } catch {
      return undefined;
    }
  }

  function requireEntry(botId) {
    const id = directoryId(botId);
    const api = currentClient();
    if (!api || typeof api.get !== 'function' || typeof api.list !== 'function') {
      throw unavailable('云空间连接器尚未提供共享客户端，请确认连接器已启用。');
    }
    let entry;
    try {
      entry = api.get(id);
    } catch (error) {
      throw unavailable('读取云空间共享客户端失败。', error);
    }
    if (!entry) {
      let known = false;
      try {
        known = api.list().some((bot) => bot?.botId === id);
      } catch { /* 没有入口时按未连接处理，不猜测身份。 */ }
      if (!known) throw unknownBot(id);
      throw unavailable('云空间机器人当前未连接，请先在连接器中完成接入。');
    }
    if (entry.status?.ready !== true || !entry.channel) {
      throw unavailable('云空间客户端尚未就绪。请保持客户端登录并停留在消息页后重试。');
    }
    return entry;
  }

  function listBots(records = []) {
    const bots = new Map();
    const api = currentClient();
    if (api && typeof api.list === 'function') {
      let listed = [];
      try {
        listed = api.list();
      } catch (error) {
        logger?.warn?.('[ecpan-policy] 无法列出云空间共享客户端', error);
      }
      for (const bot of Array.isArray(listed) ? listed : []) {
        const botId = text(bot?.botId, 128);
        const satoriId = text(bot?.satoriId, 128);
        if (!botId || !satoriId) continue;
        let identity = null;
        try { identity = api.get?.(botId)?.identity ?? null; } catch { /* 列表仍保留连接状态。 */ }
        bots.set(satoriId, {
          botId,
          satoriId,
          label: text(identity?.displayName ?? identity?.name) ?? '云空间机器人',
          connected: true,
          ready: bot?.status?.ready === true,
        });
      }
    }
    // 已保存但当前离线的配置仍需可见；此时只允许查看/删除，不允许目录搜索。
    for (const record of Array.isArray(records) ? records : []) {
      const satoriId = typeof record?.chatKey === 'string' ? record.chatKey.split('|')[0] : '';
      if (!satoriId || bots.has(satoriId)) continue;
      bots.set(satoriId, {
        botId: null,
        satoriId,
        label: '未连接的云空间机器人',
        connected: false,
        ready: false,
      });
    }
    return [...bots.values()].sort((left, right) => (
      Number(right.connected) - Number(left.connected)
      || left.label.localeCompare(right.label, 'zh-Hans-CN') || left.satoriId.localeCompare(right.satoriId)
    ));
  }

  /** 真正打目录的那一步；由 search() 合并并发。 */
  async function runSearch(botId, normalizedScope, query) {
    const entry = requireEntry(botId);
    let result;
    if (typeof entry.provider?.searchContacts === 'function') {
      result = await entry.provider.searchContacts({
        query,
        scope: normalizedScope === 'user' ? 'users' : 'groups',
      });
      if (!validSearchResult(result)) throw unavailable('云空间目录搜索返回了无效结果。');
    } else if (normalizedScope === 'user' && typeof entry.channel.searchUsers === 'function') {
      const found = await entry.channel.searchUsers(query);
      if (!Array.isArray(found?.users) || typeof found?.hasMore !== 'boolean') {
        throw unavailable('云空间用户搜索返回了无效结果。');
      }
      result = {
        contacts: found.users.map((user) => ({ ...user, kind: 'user' })),
        complete: !found.hasMore,
        hasMore: found.hasMore,
      };
    } else if (normalizedScope === 'group' && typeof entry.channel.searchGroups === 'function') {
      const found = await entry.channel.searchGroups(query);
      if (!Array.isArray(found?.groups) || typeof found?.hasMore !== 'boolean') {
        throw unavailable('云空间群搜索返回了无效结果。');
      }
      result = {
        contacts: found.groups.map((group) => ({ ...group, kind: 'group' })),
        complete: !found.hasMore,
        hasMore: found.hasMore,
      };
    } else {
      throw unavailable('当前云空间连接器不支持目录搜索。');
    }

    // 目录返回的可能是脏数据：单条畸形命中只跳过并记警告，不让整次搜索失败
    // （边输边搜时，一条脏数据就会让面板一直报错）。类型不符仍 fail-closed 抛错，
    // 因为它意味着把群命中写进人白名单，属于跨范围的逻辑错误而不是脏数据。
    const seen = new Set();
    const contacts = [];
    let skipped = 0;
    for (const contact of result.contacts) {
      if (contact === null || typeof contact !== 'object' || Array.isArray(contact)) {
        skipped += 1;
        continue;
      }
      if (contact.kind && contact.kind !== normalizedScope && contact.kind !== `${normalizedScope}s`) {
        throw unavailable('云空间目录搜索返回了错误类型的联系人。');
      }
      let normalized;
      try {
        normalized = publicContact(contact, normalizedScope, entry.satoriId);
      } catch (error) {
        skipped += 1;
        continue;
      }
      // 同一 id 重复出现时只留第一条：面板的 chips 与命中列表都按 id 去重。
      if (seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      contacts.push(normalized);
    }
    if (skipped > 0) {
      logger?.warn?.(`[ecpan-policy] 目录搜索丢弃了 ${skipped} 条无效命中`);
    }
    // provider 的 hasMore 只描述它自己的截断；本层还会截到 DIRECTORY_MAX_RESULTS，
    // 因此必须把它也算进去，否则面板的“还有更多结果”提示永远不会出现。
    const truncated = contacts.length > DIRECTORY_MAX_RESULTS;
    const hasMore = result.hasMore === true || truncated;
    return {
      contacts: contacts.slice(0, DIRECTORY_MAX_RESULTS),
      complete: !hasMore,
      hasMore,
    };
  }

  /**
   * 按人名/手机号或群名搜索目录。
   *
   * 边输边搜会在去抖窗口之外产生同一关键字的重复请求，这里把仍在飞的那一次共享给
   * 后来者，既保证返回一致，也避免把目录 RPC 放大成风暴。不缓存已完成结果：目录是
   * 实时数据，缓存会让刚改名/新建的群搜不到。
   *
   * @param {unknown} botId - 连接器本地 botId。
   * @param {unknown} keyword - 用户输入，归一化后为空时直接返回空结果。
   * @param {unknown} scope - `user` 或 `group`。
   * @returns {Promise<{contacts: object[], complete: boolean, hasMore: boolean}>}
   */
  async function search(botId, keyword, scope) {
    const normalizedScope = normalizeDirectoryScope(scope);
    const query = normalizeDirectoryKeyword(keyword);
    if (!query) return { contacts: [], complete: true, hasMore: false };
    const key = `${directoryId(botId)}|${normalizedScope}|${query}`;
    const running = inFlight.get(key);
    if (running !== undefined) return running;
    // 只在显式 search() 调用里合并；超过上限就不再记账，宁可多打一次也不无限增长。
    if (inFlight.size >= MAX_INFLIGHT_SEARCHES) {
      logger?.warn?.('[ecpan-policy] 目录搜索并发过多，跳过本次合并');
      return runSearch(botId, normalizedScope, query);
    }
    let tracked;
    const pending = runSearch(botId, normalizedScope, query);
    tracked = pending.finally(() => {
      if (inFlight.get(key) === tracked) inFlight.delete(key);
    });
    inFlight.set(key, tracked);
    return tracked;
  }

  async function resolve(botId, scope, ids) {
    const normalizedScope = normalizeDirectoryScope(scope);
    if (!Array.isArray(ids) || ids.length > DIRECTORY_MAX_IDS) {
      throw invalidPolicy(`名称解析 ids 必须是最多 ${DIRECTORY_MAX_IDS} 条的数组。`);
    }
    const wanted = [...new Set(ids.map((id) => directoryId(id, normalizedScope)))];
    if (wanted.length === 0) return [];
    const entry = requireEntry(botId);
    const method = normalizedScope === 'user' ? 'userInfo' : 'groupInfo';
    if (typeof entry.channel[method] !== 'function') return [];
    const resolved = [];
    for (const id of wanted) {
      try {
        const profile = await entry.channel[method](id);
        if (!profile) continue;
        resolved.push(publicContact({
          ...profile,
          userId: normalizedScope === 'user' ? id : undefined,
          groupId: normalizedScope === 'group' ? id : undefined,
        }, normalizedScope, entry.satoriId));
      } catch (error) {
        // 单个名字无法解析时保留 chip 并明确标注“未识别”，不影响其它已保存配置。
        logger?.warn?.(`[ecpan-policy] 无法解析${normalizedScope === 'user' ? '用户' : '群'}名称`, error);
      }
    }
    return resolved;
  }

  return Object.freeze({ listBots, search, resolve });
}
