import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol';
import * as plugin from '../src/index.mjs';
import { ECPAN_POLICY_DOMAIN, ECPAN_POLICY_DOMAIN_NAME, ecpanPolicyKey } from '../src/store.mjs';

const DISPATCH = Object.freeze({
  agentPreset: 'im-agent',
  cwd: 'D:\\workspace',
  provider: 'lingji',
  model: 'model-a',
});

function sessionHost() {
  const records = new Map();
  const deliveries = [];
  return {
    records,
    deliveries,
    async ensure(spec) {
      const record = { ...spec, sessionId: `${spec.key}#0`, generation: 0, createdAt: 1, lastActiveAt: 1 };
      records.set(spec.key, record);
      return record;
    },
    get(key) { return records.get(key); },
    deliveredTo(key, id) {
      return deliveries.find((item) => item.key === key && item.id === id)?.sessionId;
    },
    async deliver(target, delivery) {
      deliveries.push({ ...delivery, key: [...records.values()].find((r) => r.sessionId === target)?.key });
    },
    async reset(key) {
      const known = records.get(key);
      records.set(key, {
        ...known,
        generation: known.generation + 1,
        sessionId: `${key}#${known.generation + 1}`,
      });
      return known.sessionId;
    },
  };
}

function fakeStorageDomain() {
  const media = new Map();
  return {
    media,
    async open(spec) {
      if (!media.has(spec.name)) media.set(spec.name, { tables: new Map() });
      const state = media.get(spec.name);
      const tables = new Map();
      return {
        async close() {},
        table(name) {
          if (!spec.tables[name]) throw new Error(`unknown table ${name}`);
          if (!tables.has(name)) {
            if (!state.tables.has(name)) state.tables.set(name, new Map());
            const records = state.tables.get(name);
            tables.set(name, {
              get: (key) => records.get(key),
              entries: () => records.entries(),
              async put(key, value) { records.set(key, structuredClone(spec.tables[name].valueSchema.parse(value))); },
              async delete(key) { return records.delete(key); },
            });
          }
          return tables.get(name);
        },
      };
    },
  };
}

function eventFor(sessions, { messageId = 'm-1', chatId = 'g456', senderId = 'member-1', addressed = false } = {}) {
  const message = {
    key: `ecpan:app|${messageId}`,
    chat: { key: `ecpan:app|${chatId}`, ref: { id: chatId, type: 'group' } },
    sender: { id: senderId, self: false },
    addressed,
  };
  const event = {
    message,
    source: {
      id: 'im-connector:bot-1',
      bot: 'ecpan:app',
      writable: true,
      store: 'all',
      dispatch: { output: 'none', delivery: 'steer', prompt: '', ...DISPATCH },
    },
    bot: { id: 'ecpan:app', platform: 'ecpan' },
    replies: [],
    async reply(text) { event.replies.push(text); return { status: 'confirmed' }; },
    async deliver(target, options) { await sessions.deliver(target, { ...options, id: message.key }); },
  };
  return event;
}

test('插件以注入 im 的方式装载，并提供 ctx.ecpanPolicy 与可被官方读取的 Remote 标记', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const sessions = sessionHost();
  ctx.provide('im', { sessions, outputs: { register: () => () => {}, get: () => undefined } });
  ctx.provide('imConnector', { list: () => [] });

  await ctx.plugin(plugin);
  assert.equal(plugin.name, 'ecpan-policy');
  assert.deepEqual(plugin.inject, ['im']);
  assert.equal(typeof ctx.ecpanPolicy?.list, 'function');
  assert.equal(ctx.ecpanPolicy.status().backend, 'memory');
  // 官方读取器（自带的 remoteMethods）必须能读到本包手写的原型描述符。
  const markers = remoteMethods(ctx.ecpanPolicy);
  assert.deepEqual(markers.map((marker) => marker.method), [
    'get', 'list', 'remove', 'set', 'status', 'directoryBots', 'searchDirectory', 'resolveDirectory',
  ]);
  assert.ok(markers.every((marker) => marker.invocation.kind === 'direct'));
  assert.equal(markers.find((marker) => marker.method === 'remove').exportName, 'removeChat');
  // 面板走的就是同一批方法。
  assert.equal(typeof ctx.ecpanPolicy.set, 'function');
  await ctx.ecpanPolicy.set('ecpan:app|g456', {
    mode: 'allowlist',
    users: [{ id: 'member-1', canExecuteCommands: false }],
    freeResponse: true,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  });
  assert.equal(ctx.ecpanPolicy.list().length, 1);
});

/**
 * 一个与会话命令插件同形的监听器：prepend 注册，命中命令就执行并返回 handled。
 *
 * 形状照 `@deepseek-ai/dsh-im-session-commands/src/index.ts:35-36`（`prepend: true`）
 * 与 `src/commands.ts:150-171`（仅处理 addressed 的 `message.command`，处理完即 handled）。
 */
function registerSessionCommandsLike(ctx, order) {
  return ctx.plugin({
    name: 'slash-commands',
    apply(scope) {
      scope.on('im/message', async (event, next) => {
        if (event.message?.command === undefined || event.message.addressed !== true) return next();
        order.push('slash-exec');
        await event.reply('slash executed');
        return { kind: 'handled', by: 'session-commands' };
      }, { prepend: true });
    },
  });
}

test('slash 先装载、policy 后装载时：无权限的 /new 得到中文拒绝，且官方命令插件不执行', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const sessions = sessionHost();
  ctx.provide('im', { sessions, outputs: { register: () => () => {}, get: () => undefined } });
  ctx.provide('imConnector', { list: () => [] });
  const order = [];
  // 先装载"官方命令插件"：它 prepend 到瀑布最前。
  await registerSessionCommandsLike(ctx, order);
  // 官方 bundle 之后才装载本插件：cordis 的 prepend 是 unshift（cordis/lib/index.js:839,991），
  // 因此后注册的本监听器落在它前面——这正是本 bundle 必须排在 IM bundle 之后的原因。
  await ctx.plugin(plugin);
  const event = eventFor(sessions, { chatId: 'u999', addressed: true, senderId: 'u999' });
  event.message.command = { name: 'new', rawInput: '' };
  const outcome = await ctx.waterfall('im/message', event, async () => ({ kind: 'ignored' }));
  assert.deepEqual(outcome, { kind: 'handled', by: 'ecpan-policy', sessions: [] });
  assert.deepEqual(event.replies, [
    '你可以发送普通消息，但没有执行命令的权限。请联系管理员在「云空间策略」面板中，为当前会话开启你的命令权限后重试。',
  ]);
  assert.deepEqual(order, [], '被拒绝的命令绝不能到达官方命令插件');
});

test('policy 早装载、slash 后装载时：无权限的 /new 会被官方命令插件执行（失败模式回归）', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const sessions = sessionHost();
  ctx.provide('im', { sessions, outputs: { register: () => () => {}, get: () => undefined } });
  ctx.provide('imConnector', { list: () => [] });
  const order = [];
  await ctx.plugin(plugin);
  await registerSessionCommandsLike(ctx, order);
  const event = eventFor(sessions, { chatId: 'u999', addressed: true, senderId: 'u999' });
  event.message.command = { name: 'new', rawInput: '' };
  const outcome = await ctx.waterfall('im/message', event, async () => ({ kind: 'ignored' }));
  // 标题与断言是同一个事实：瀑布里 policy 排在官方 slash 之后时，命令权限形同虚设。
  // 这条用例固定的是失败模式本身（回归护栏），不是期望行为；
  // 因此本插件所在行必须排在同一 profile 的 @deepseek-ai/dsh-im-bundle 之后。
  assert.equal(outcome.by, 'session-commands');
  assert.deepEqual(order, ['slash-exec']);
  assert.deepEqual(event.replies, ['slash executed']);
});

test('卸载策略插件后，免 @ 消息重新交回 router 与后续监听器', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const sessions = sessionHost();
  ctx.provide('im', { sessions, outputs: { register: () => () => {}, get: () => undefined } });
  ctx.provide('imConnector', { list: () => [] });
  const order = [];
  const fiber = await ctx.plugin(plugin);
  await ctx.ecpanPolicy.set('ecpan:app|g456', {
    mode: 'allowlist',
    users: [{ id: 'member-1', canExecuteCommands: false }],
    freeResponse: true,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  });
  await ctx.plugin({
    name: 'router-like',
    apply(scope) {
      scope.on('im/message', async (_event, next) => { order.push('router'); return next(); });
    },
  });
  const taken = eventFor(sessions, { messageId: 'm-1' });
  const originalDeliver = taken.deliver;
  taken.deliver = async (...args) => { order.push('policy-deliver'); return originalDeliver(...args); };
  const outcome = await ctx.waterfall('im/message', taken, async () => {
    order.push('fallback');
    return { kind: 'ignored' };
  });
  assert.equal(outcome.kind, 'handled');
  assert.deepEqual(order, ['policy-deliver']);

  await fiber.dispose();
  order.length = 0;
  const deliveredBefore = sessions.deliveries.length;
  await ctx.waterfall('im/message', eventFor(sessions, { messageId: 'm-2' }), async () => {
    order.push('fallback');
    return { kind: 'ignored' };
  });
  assert.deepEqual(order, ['router', 'fallback']);
  assert.equal(sessions.deliveries.length, deliveredBefore);
});

test('storageDomain 在装载时就绪时，策略落在 ecpan_policy 域', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const sessions = sessionHost();
  const storageDomain = fakeStorageDomain();
  ctx.provide('im', { sessions, outputs: { register: () => () => {}, get: () => undefined } });
  ctx.provide('imConnector', { list: () => [] });
  ctx.provide('storageDomain', storageDomain);
  await ctx.plugin(plugin);
  assert.equal(ctx.ecpanPolicy.status().backend, 'storage');
  await ctx.ecpanPolicy.set('ecpan:app|u123', {
    mode: 'allowlist',
    users: [{ id: 'u123', canExecuteCommands: true }],
    freeResponse: false,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  });
  const rows = storageDomain.media.get(ECPAN_POLICY_DOMAIN_NAME).tables.get('policy');
  assert.ok(rows.has(ecpanPolicyKey('ecpan:app|u123')));
  assert.equal(rows.size, 1);
  assert.equal(ECPAN_POLICY_DOMAIN.name, 'ecpan_policy');
});

test('没有 storageDomain 时插件照常装载，命令权限仍然生效', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const sessions = sessionHost();
  ctx.provide('im', { sessions, outputs: { register: () => () => {}, get: () => undefined } });
  ctx.provide('imConnector', { list: () => [] });
  await ctx.plugin(plugin);
  const event = eventFor(sessions, { chatId: 'u999', addressed: true, senderId: 'u999' });
  event.message.command = { name: 'new', rawInput: '' };
  const outcome = await ctx.waterfall('im/message', event, async () => ({ kind: 'ignored' }));
  assert.equal(outcome.kind, 'handled');
  assert.equal(event.replies.length, 1);
  assert.match(event.replies[0], /没有执行命令的权限/u);
});
