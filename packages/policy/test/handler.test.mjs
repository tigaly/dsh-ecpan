import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEcpanPolicyHandler,
  ECPAN_COMPOSITION_RESET_REASON,
  ECPAN_CONVERSATION_OWNER,
  ECPAN_FINAL_TEXT_OUTPUT,
  ecpanConversationKey,
  POLICY_TEXTS,
} from '../src/handler.mjs';
import { createPolicyStore } from '../src/store.mjs';

const BOT_RECORD = Object.freeze({
  id: 'bot-1',
  platform: 'ecpan',
  satoriId: 'ecpan:app',
});

const BASE_DISPATCH = Object.freeze({
  agentPreset: 'im-agent',
  cwd: 'D:\\workspace',
  provider: 'lingji',
  model: 'model-a',
});

/** 官方 `ImSessions` 里 handler 会用到的那一面，含跨代去重。 */
class MemorySessionHost {
  records = new Map();
  deliveries = [];
  resets = [];

  async ensure(spec) {
    const known = this.records.get(spec.key);
    if (known && known.owner !== spec.owner) throw new Error('ownership');
    const record = {
      ...spec,
      sessionId: known?.sessionId ?? `${spec.key}#0`,
      generation: known?.generation ?? 0,
      createdAt: known?.createdAt ?? 1,
      lastActiveAt: known?.lastActiveAt ?? 1,
    };
    this.records.set(spec.key, record);
    return record;
  }

  get(keyOrId) {
    return this.records.get(keyOrId)
      ?? [...this.records.values()].find((record) => record.sessionId === keyOrId);
  }

  deliveredTo(key, deliveryId) {
    return this.deliveries.find((delivery) => delivery.key === key && delivery.id === deliveryId)?.sessionId;
  }

  async deliver(target, delivery) {
    const record = this.get(target);
    assert.ok(record, 'delivery targets a hosted session');
    if (this.deliveries.some((item) => item.sessionId === record.sessionId && item.id === delivery.id)) return;
    this.deliveries.push({ ...delivery, key: record.key, sessionId: record.sessionId });
  }

  async reset(key, reason, options = {}) {
    const known = this.records.get(key);
    if (!known) return undefined;
    if (options.expectedGeneration !== undefined && known.generation !== options.expectedGeneration) return undefined;
    this.resets.push({ key, reason, options, replaced: known.sessionId });
    const next = {
      ...known,
      generation: known.generation + 1,
      sessionId: `${key}#${known.generation + 1}`,
      createdAt: known.createdAt + 1,
    };
    this.records.set(key, next);
    return known.sessionId;
  }
}

async function harness({ records = [], dispatch = { ...BASE_DISPATCH } } = {}) {
  const sessions = new MemorySessionHost();
  const bot = { ...BOT_RECORD, access: { dispatch, writable: true } };
  const ctx = { im: { sessions }, imConnector: { list: () => [bot] } };
  const store = createPolicyStore({ now: () => new Date('2026-12-15T00:00:00.000Z') });
  for (const { chatKey, ...patch } of records) await store.set(chatKey, patch);
  const warnings = [];
  const logger = { warn: (...args) => warnings.push(args) };
  const handler = createEcpanPolicyHandler({ ctx, store, logger });
  return {
    ctx, sessions, store, bot, handler, warnings, logger,
    setDispatch(next) { bot.access = { ...bot.access, dispatch: next }; },
  };
}

function eventFor(h, {
  messageId = 'message-1',
  chatId = 'u123',
  type = 'direct',
  addressed = true,
  self = false,
  platform = 'ecpan',
  senderId = 'u123',
  command = undefined,
  dispatch = h.bot.access.dispatch,
  writable = true,
  replyFails = false,
} = {}) {
  const message = {
    key: `ecpan:app|${messageId}`,
    chat: { key: `ecpan:app|${chatId}`, ref: { id: chatId, type } },
    sender: { id: senderId, self },
    addressed,
    ...(command === undefined ? {} : { command }),
  };
  const resolved = dispatch === undefined ? undefined : {
    output: 'none', delivery: 'steer', prompt: '', ...dispatch,
  };
  const event = {
    message,
    source: {
      id: 'im-connector:bot-1', bot: 'ecpan:app', writable, store: 'all', dispatch: resolved,
    },
    bot: { id: 'ecpan:app', platform },
    deliverCalls: [],
    replies: [],
    async reply(content) {
      if (replyFails) throw new Error('im write failed');
      event.replies.push(content);
      return { status: 'confirmed' };
    },
    async deliver(target, options) {
      event.deliverCalls.push({ target, options });
      await h.sessions.deliver(target, {
        ...options,
        id: options.id ?? message.key,
        content: options.content ?? [message],
      });
    },
  };
  return event;
}

const ignored = async () => ({ kind: 'ignored', reason: 'next' });

const DIRECT_RECORD = Object.freeze({
  chatKey: 'ecpan:app|u123',
  mode: 'allowlist',
  users: [{ id: 'u123', canExecuteCommands: true }],
  freeResponse: false,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

const GROUP_RECORD = Object.freeze({
  chatKey: 'ecpan:app|g456',
  mode: 'allowlist',
  users: [{ id: 'member-1', canExecuteCommands: false }],
  freeResponse: true,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

test('非 ecpan、机器人自己、以及没有 dispatch 的消息一律放行给下一个监听器', async () => {
  const h = await harness({ records: [DIRECT_RECORD] });
  const cases = [
    eventFor(h, { platform: 'lark' }),
    eventFor(h, { self: true }),
    eventFor(h, { dispatch: undefined }),
  ];
  for (const event of cases) {
    assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
  }
  assert.equal(h.sessions.records.size, 0);
  assert.equal(h.sessions.deliveries.length, 0);
});

test('有命令权限且私聊的 /new 原样放行给 router 与官方命令插件', async () => {
  const h = await harness({ records: [DIRECT_RECORD] });
  const event = eventFor(h, { command: { name: 'new', rawInput: '' } });
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
  assert.deepEqual(event.replies, []);
  assert.equal(h.sessions.records.size, 0);
});

test('无命令权限时回一条中文拒绝文案并标记已处理', async () => {
  const h = await harness({ records: [DIRECT_RECORD] });
  const event = eventFor(h, { senderId: 'u999', command: { name: 'new', rawInput: '' } });
  const outcome = await h.handler(event, ignored);
  assert.deepEqual(outcome, { kind: 'handled', by: 'ecpan-policy', sessions: [] });
  assert.deepEqual(event.replies, [POLICY_TEXTS.commandDenied]);
  assert.equal(h.sessions.deliveries.length, 0);
});

test('未配置的聊天默认拒绝命令（fail-closed）', async () => {
  const h = await harness();
  const event = eventFor(h, { command: { name: 'stop', rawInput: '' } });
  const outcome = await h.handler(event, ignored);
  assert.equal(outcome.kind, 'handled');
  assert.deepEqual(event.replies, [POLICY_TEXTS.commandDenied]);
});

test('privateOnlyCommands 在群聊拒绝命令，即便发送者本来有权限', async () => {
  const h = await harness({
    records: [{
      chatKey: 'ecpan:app|g456',
      mode: 'allowlist',
      users: [{ id: 'member-1', canExecuteCommands: true }],
      freeResponse: false,
      steerRequiresCommand: false,
      privateOnlyCommands: true,
    }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', command: { name: 'history', rawInput: '' },
  });
  const outcome = await h.handler(event, ignored);
  assert.equal(outcome.kind, 'handled');
  assert.deepEqual(event.replies, [POLICY_TEXTS.privateOnly]);
});

test('群内免 @ 开启时自行投递，并复用 router 的会话键、owner 与输出渲染器', async () => {
  const h = await harness({ records: [GROUP_RECORD] });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-1',
  });
  const outcome = await h.handler(event, ignored);
  const key = ecpanConversationKey('ecpan:app|g456');
  assert.deepEqual(outcome, { kind: 'handled', by: 'ecpan-policy', sessions: [`${key}#0`] });
  const record = h.sessions.records.get(key);
  assert.equal(record.owner, ECPAN_CONVERSATION_OWNER);
  assert.deepEqual(record.bindings, [{ chat: 'ecpan:app|g456', writable: true, home: true }]);
  assert.equal(record.output, ECPAN_FINAL_TEXT_OUTPUT);
  assert.deepEqual(event.deliverCalls, [{
    target: `${key}#0`,
    options: { mode: 'steer', media: true },
  }]);
  assert.equal('id' in event.deliverCalls[0].options, false, '投递 id 必须保持官方默认 message.key');
});

test('同一条群消息第二次到达时按 deliveredTo 去重，不再投递', async () => {
  const h = await harness({ records: [GROUP_RECORD] });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-2',
  });
  const first = await h.handler(event, ignored);
  const second = await h.handler(event, ignored);
  assert.deepEqual(second, first);
  assert.equal(event.deliverCalls.length, 1);
  assert.equal(h.sessions.deliveries.length, 1);
});

test('免 @ 关闭时未 @ 的群消息放行，不抢 router 的活', async () => {
  const h = await harness({
    records: [{ ...GROUP_RECORD, freeResponse: false }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false,
  });
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
  assert.equal(h.sessions.records.size, 0);
});

test('open 模式下名单外成员也能免 @ 搭话，但命令仍然被拒', async () => {
  const h = await harness({
    records: [{ ...GROUP_RECORD, mode: 'open', users: [] }],
  });
  const free = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'outsider', addressed: false, messageId: 'open-1',
  });
  assert.equal((await h.handler(free, ignored)).kind, 'handled');
  const command = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'outsider', messageId: 'open-2',
    command: { name: 'new', rawInput: '' },
  });
  assert.equal((await h.handler(command, ignored)).kind, 'handled');
  assert.deepEqual(command.replies, [POLICY_TEXTS.commandDenied]);
});

test('allowlist 模式下名单外成员的免 @ 不生效', async () => {
  const h = await harness({ records: [GROUP_RECORD] });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'outsider', addressed: false,
  });
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
});

test('steer 门槛开启且发送者无权限时，降级为 followup 投递', async () => {
  const h = await harness({
    records: [{ ...DIRECT_RECORD, users: [{ id: 'u123', canExecuteCommands: false }], steerRequiresCommand: true }],
  });
  const event = eventFor(h);
  const outcome = await h.handler(event, ignored);
  assert.equal(outcome.kind, 'handled');
  assert.deepEqual(event.deliverCalls, [{
    target: ecpanConversationKey('ecpan:app|u123') + '#0',
    options: { mode: 'followup', media: true },
  }]);
});

test('steer 门槛开启但发送者有权限时保持官方 steer（放行给 router）', async () => {
  const h = await harness({
    records: [{ ...DIRECT_RECORD, steerRequiresCommand: true }],
  });
  const event = eventFor(h);
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
  assert.equal(h.sessions.records.size, 0);
});

test('免 @ 路径同样受 steer 门槛约束：无权限时投递 followup 而不是 steer', async () => {
  const h = await harness({
    records: [{ ...GROUP_RECORD, steerRequiresCommand: true }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-steer',
  });
  const outcome = await h.handler(event, ignored);
  assert.equal(outcome.kind, 'handled');
  assert.deepEqual(event.deliverCalls, [{
    target: ecpanConversationKey('ecpan:app|g456') + '#0',
    options: { mode: 'followup', media: true },
  }]);
});

test('免 @ 路径在发送者有命令权限时仍按 dispatch 的 steer 投递', async () => {
  const h = await harness({
    records: [{
      ...GROUP_RECORD,
      users: [{ id: 'member-1', canExecuteCommands: true }],
      steerRequiresCommand: true,
    }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-steer-ok',
  });
  await h.handler(event, ignored);
  assert.equal(event.deliverCalls[0].options.mode, 'steer');
});

test('免 @ 路径在 steer 门槛关闭时即使发送者无权限也保持 steer', async () => {
  const h = await harness({
    records: [{ ...GROUP_RECORD, steerRequiresCommand: false }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-no-gate',
  });
  await h.handler(event, ignored);
  assert.deepEqual(event.deliverCalls, [{
    target: ecpanConversationKey('ecpan:app|g456') + '#0',
    options: { mode: 'steer', media: true },
  }]);
});

test('免 @ 关闭 + steer 门槛开 + 发送者无权限时，未 @ 的群消息仍然原样放行', async () => {
  const h = await harness({
    records: [{ ...GROUP_RECORD, freeResponse: false, steerRequiresCommand: true }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-no-free',
  });
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
  assert.deepEqual(event.deliverCalls, []);
  assert.equal(h.sessions.records.size, 0, '门槛不能凭空创建一次投递');
});

test('门槛只降级本来会发生的投递：addressed + 门槛开 + 无权限仍是 followup', async () => {
  const h = await harness({
    records: [{ ...DIRECT_RECORD, users: [{ id: 'u123', canExecuteCommands: false }], steerRequiresCommand: true }],
  });
  const event = eventFor(h);
  assert.equal((await h.handler(event, ignored)).kind, 'handled');
  assert.deepEqual(event.deliverCalls, [{
    target: ecpanConversationKey('ecpan:app|u123') + '#0',
    options: { mode: 'followup', media: true },
  }]);
});

test('免 @ 关 + 门槛开 + 发送者有权限时也不投递未 @ 群消息', async () => {
  const h = await harness({
    records: [{
      ...GROUP_RECORD,
      freeResponse: false,
      steerRequiresCommand: true,
      users: [{ id: 'member-1', canExecuteCommands: true }],
    }],
  });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false, messageId: 'group-no-free-perm',
  });
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
  assert.deepEqual(event.deliverCalls, []);
  assert.equal(h.sessions.records.size, 0);
});

/**
 * 投递判据表（与 README「投递判据」同一张表，机器校验版）。
 *
 * 一句话语义：只有当这一条本来就会投递（addressed 或该群开了 freeResponse）时，
 * 才谈投递模式；否则一律 next()，交回官方链路。
 */
const DELIVERY_MATRIX = Object.freeze([
  { name: 'addressed / 门槛关 / 无权限', addressed: true, freeResponse: false, gate: false, perm: false, outcome: 'next' },
  { name: 'addressed / 门槛开 / 有权限', addressed: true, freeResponse: false, gate: true, perm: true, outcome: 'next' },
  { name: 'addressed / 门槛开 / 无权限', addressed: true, freeResponse: false, gate: true, perm: false, outcome: 'followup' },
  { name: '未@ / 免@关 / 门槛关', addressed: false, freeResponse: false, gate: false, perm: false, outcome: 'next' },
  { name: '未@ / 免@关 / 门槛开 / 有权限', addressed: false, freeResponse: false, gate: true, perm: true, outcome: 'next' },
  { name: '未@ / 免@关 / 门槛开 / 无权限（D4）', addressed: false, freeResponse: false, gate: true, perm: false, outcome: 'next' },
  { name: '未@ / 免@开 / 门槛关 / 无权限', addressed: false, freeResponse: true, gate: false, perm: false, outcome: 'steer' },
  { name: '未@ / 免@开 / 门槛开 / 有权限', addressed: false, freeResponse: true, gate: true, perm: true, outcome: 'steer' },
  { name: '未@ / 免@开 / 门槛开 / 无权限', addressed: false, freeResponse: true, gate: true, perm: false, outcome: 'followup' },
]);

test('投递判据表：addressed × freeResponse × 门槛 × 权限 的九种组合逐一核对', async () => {
  for (const row of DELIVERY_MATRIX) {
    const group = row.addressed === false;
    const chatId = group ? 'g456' : 'u123';
    const h = await harness({
      records: [{
        chatKey: `ecpan:app|${chatId}`,
        mode: 'allowlist',
        users: [{ id: 'u123', canExecuteCommands: row.perm }, { id: 'member-1', canExecuteCommands: row.perm }],
        freeResponse: row.freeResponse,
        steerRequiresCommand: row.gate,
        privateOnlyCommands: false,
      }],
    });
    const event = eventFor(h, {
      chatId,
      type: group ? 'group' : 'direct',
      senderId: group ? 'member-1' : 'u123',
      addressed: row.addressed,
      messageId: `matrix-${row.name}`,
    });
    const outcome = await h.handler(event, ignored);
    if (row.outcome === 'next') {
      assert.deepEqual(outcome, { kind: 'ignored', reason: 'next' }, `${row.name}: 必须交回官方链路`);
      assert.deepEqual(event.deliverCalls, [], `${row.name}: 不得投递`);
    } else {
      assert.equal(outcome.kind, 'handled', `${row.name}: 应由本插件投递`);
      assert.deepEqual(event.deliverCalls.map((call) => call.options.mode), [row.outcome], `${row.name}: 投递模式不符`);
    }
  }
});

test('策略数据损坏时按 policy-unavailable 拒绝命令并说明原因', async () => {
  const h = await harness({ records: [DIRECT_RECORD] });
  const broken = {
    get: () => null,
    list: () => [],
    async resolve() { return { unavailable: true, reason: 'policy-unavailable' }; },
    status: () => ({ version: 1, backend: 'storage', available: false, chats: 0, damaged: ['ecpan:app|u123'] }),
  };
  const handler = createEcpanPolicyHandler({ ctx: h.ctx, store: broken, logger: h.logger });
  const event = eventFor(h, { command: { name: 'new', rawInput: '' } });
  const outcome = await handler(event, ignored);
  assert.equal(outcome.kind, 'handled');
  assert.deepEqual(event.replies, [POLICY_TEXTS.unavailable]);
});

test('策略存储抛错时普通消息仍然放行，不因异常抢走 router 的消息', async () => {
  const h = await harness({ records: [GROUP_RECORD] });
  const throwing = {
    get: () => null,
    list: () => [],
    async resolve() { throw new Error('storage exploded'); },
    status: () => ({ version: 1, backend: 'memory', available: false, chats: 0, damaged: [] }),
  };
  const handler = createEcpanPolicyHandler({ ctx: h.ctx, store: throwing, logger: h.logger });
  const event = eventFor(h, { chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false });
  assert.deepEqual(await handler(event, ignored), { kind: 'ignored', reason: 'next' });
  assert.equal(h.warnings.length, 1);
});

test('组合变化只重置当前聊天，并带 expectedGeneration 护栏', async () => {
  const h = await harness({
    records: [{ ...DIRECT_RECORD, users: [{ id: 'u123', canExecuteCommands: false }], steerRequiresCommand: true }],
  });
  await h.handler(eventFor(h, { messageId: 'first' }), ignored);
  const key = ecpanConversationKey('ecpan:app|u123');
  const before = h.sessions.records.get(key).sessionId;
  h.setDispatch({ ...BASE_DISPATCH, model: 'model-b' });
  const event = eventFor(h, { messageId: 'second' });
  await h.handler(event, ignored);
  const after = h.sessions.records.get(key);
  assert.equal(after.generation, 1);
  assert.notEqual(after.sessionId, before);
  assert.deepEqual(h.sessions.resets, [{
    key,
    reason: ECPAN_COMPOSITION_RESET_REASON,
    options: { expectedGeneration: 0 },
    replaced: before,
  }]);
});

test('拒绝文案发送失败不会让整条 waterfall 失败', async () => {
  const h = await harness({ records: [DIRECT_RECORD] });
  const event = eventFor(h, {
    senderId: 'u999', command: { name: 'new', rawInput: '' }, replyFails: true,
  });
  const outcome = await h.handler(event, ignored);
  assert.deepEqual(outcome, { kind: 'handled', by: 'ecpan-policy', sessions: [] });
  assert.equal(h.warnings.length, 1);
});

test('拒收未触发的投递异常会回退给 router，而不是变成 handled 的假成功', async () => {
  const h = await harness({ records: [GROUP_RECORD] });
  const event = eventFor(h, {
    chatId: 'g456', type: 'group', senderId: 'member-1', addressed: false,
  });
  event.deliver = async () => { throw new Error('session gone'); };
  assert.deepEqual(await h.handler(event, ignored), { kind: 'ignored', reason: 'next' });
});
