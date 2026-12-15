/**
 * 独立验收（不照抄作者用例）：Host 目录搜索在“边输边搜”下的契约边界。
 *
 * 覆盖作者用例没覆盖的角度：
 *   - complete/hasMore 自相矛盾的结果必须 fail-closed；
 *   - 归一化后的等价关键字（全角/零宽/空白）在并发合并里必须视为同一关键字；
 *   - 合并键必须带 botId，不同 bot 不能互相串结果；
 *   - provider 缺 searchContacts 时回落 channel.searchUsers/searchGroups 的形状与 hasMore 映射；
 *   - kind: 'users'/'groups' 复数写法可接受且输出统一为单数；
 *   - 单条脏 id 跳过并警告，不拖垮整次搜索；
 *   - 并发超过合并上限时不串台、不丢请求。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectoryFacade } from '../src/directory.mjs';

const BOT = 'bot-local-1';
const SATORI = 'ecpan:app';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function user(id, name = `用户${id}`) {
  return { userId: id, kind: 'user', name, label: `${name}（138****0000）`, deptName: '研发部' };
}

function group(id, name = `群${id}`) {
  return { userId: id, kind: 'group', name, label: name, memberCount: 12 };
}

function facade({ bots = [{ botId: BOT, provider: true }], respond, channel } = {}) {
  const calls = [];
  const warnings = [];
  const entries = new Map();
  for (const spec of bots) {
    const entry = {
      botId: spec.botId,
      satoriId: spec.satoriId ?? SATORI,
      identity: { displayName: '研发助手' },
      status: { ready: true },
      channel: channel?.(spec) ?? {
        async searchUsers(keyword) { calls.push(['searchUsers', spec.botId, keyword]); return { users: [], hasMore: false }; },
        async searchGroups(keyword) { calls.push(['searchGroups', spec.botId, keyword]); return { groups: [], hasMore: false }; },
      },
    };
    if (spec.provider !== false) {
      entry.provider = {
        async searchContacts(request) {
          calls.push(['searchContacts', spec.botId, request]);
          if (respond) {
            const custom = respond(request, spec.botId);
            if (custom !== undefined) return custom;
          }
          const contacts = request.scope === 'users'
            ? [user('1001', '张三')]
            : [group('2002', '项目群')];
          return { contacts, complete: true, hasMore: false };
        },
      };
    }
    entries.set(spec.botId, entry);
  }
  const client = {
    list() { return bots.map((spec) => ({ botId: spec.botId, satoriId: spec.satoriId ?? SATORI, status: { ready: true } })); },
    get(id) { return entries.get(id) ?? null; },
  };
  const directory = createDirectoryFacade({ client, logger: { warn: (...args) => warnings.push(args) } });
  return { calls, warnings, directory };
}

test('契约：complete/hasMore 自相矛盾（complete=true & hasMore=true）时 fail-closed', async () => {
  for (const result of [
    { contacts: [user('1001')], complete: true, hasMore: true },
    { contacts: [user('1001')], complete: false, hasMore: false },
  ]) {
    const { directory } = facade({ respond: () => result });
    await assert.rejects(directory.search(BOT, '张三', 'user'), {
      code: 'ecpan-policy-directory-unavailable',
    });
  }
});

test('契约：contacts 不是数组时 fail-closed', async () => {
  const { directory } = facade({ respond: () => ({ contacts: { 0: user('1') }, complete: true, hasMore: false }) });
  await assert.rejects(directory.search(BOT, '张三', 'user'), { code: 'ecpan-policy-directory-unavailable' });
});

test('并发合并按归一化后的关键字：全角数字/零宽/空格变体只打一次目录', async () => {
  const gate = deferred();
  const { calls, directory } = facade({ respond: () => gate.promise });
  const variants = ['13800000000', '１３８００００００００', ' 138\u200B 0000 0000 ', '１３８ ００００ ００００'];
  const pending = variants.map((keyword) => directory.search(BOT, keyword, 'user'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1, `等价关键字应合并为 1 次目录调用，实际 ${calls.length}`);
  assert.equal(calls[0][2].query, '13800000000');
  gate.resolve({ contacts: [user('1001', '张三')], complete: true, hasMore: false });
  const results = await Promise.all(pending);
  for (const result of results) assert.equal(result.contacts[0].id, '1001');
});

test('并发合并键包含 botId：两个 bot 搜同一关键字不共享结果', async () => {
  const gates = [];
  const { calls, directory } = facade({
    bots: [{ botId: BOT, satoriId: SATORI }, { botId: 'bot-2', satoriId: 'ecpan:app2' }],
    respond: (request, botId) => {
      const gate = deferred();
      gates.push({ botId, gate });
      return gate.promise;
    },
  });
  const first = directory.search(BOT, '张三', 'user');
  const second = directory.search('bot-2', '张三', 'user');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 2, '不同 bot 不能合并');
  gates[0].gate.resolve({ contacts: [user('1001', '张三')], complete: true, hasMore: false });
  gates[1].gate.resolve({ contacts: [user('9001', '另一个张三')], complete: true, hasMore: false });
  const [left, right] = await Promise.all([first, second]);
  assert.equal(left.contacts[0].id, '1001');
  assert.equal(right.contacts[0].id, '9001');
  assert.equal(right.contacts[0].chatKey, 'ecpan:app2|u9001');
});

test('回落路径：provider 无 searchContacts 时用 channel.searchUsers，且 hasMore 映射为 complete=false', async () => {
  const calls = [];
  const { directory } = facade({
    bots: [{ botId: BOT, provider: false }],
    channel: () => ({
      async searchUsers(keyword) {
        calls.push(['searchUsers', keyword]);
        return { users: [user('1001', '张三')], hasMore: true };
      },
      async searchGroups() { return { groups: [], hasMore: false }; },
    }),
  });
  const result = await directory.search(BOT, '张三', 'user');
  assert.deepEqual(calls, [['searchUsers', '张三']]);
  assert.equal(result.hasMore, true);
  assert.equal(result.complete, false);
  assert.equal(result.contacts[0].kind, 'user');
});

test('回落路径：channel 返回畸形形状时 fail-closed（users 非数组 / hasMore 缺失）', async () => {
  for (const broken of [{ users: null, hasMore: false }, { users: [], hasMore: undefined }]) {
    const { directory } = facade({
      bots: [{ botId: BOT, provider: false }],
      channel: () => ({
        async searchUsers() { return broken; },
        async searchGroups() { return broken; },
      }),
    });
    await assert.rejects(directory.search(BOT, '张三', 'user'), { code: 'ecpan-policy-directory-unavailable' });
  }
});

test('kind 复数写法可接受，输出统一为单数且 chatKey 前缀正确', async () => {
  const { directory } = facade({
    respond: () => ({
      contacts: [{ userId: '2002', kind: 'groups', name: '项目群' }],
      complete: true,
      hasMore: false,
    }),
  });
  const result = await directory.search(BOT, '项目', 'group');
  assert.equal(result.contacts[0].kind, 'group');
  assert.equal(result.contacts[0].chatKey, 'ecpan:app|g2002');
});

test('单条脏 id 被跳过并警告，有效命中保留', async () => {
  const { directory, warnings } = facade({
    respond: () => ({
      contacts: [
        { userId: '', name: '空 id' },
        { userId: { nested: true }, name: '对象 id' },
        user('1001', '张三'),
      ],
      complete: true,
      hasMore: false,
    }),
  });
  const result = await directory.search(BOT, '张', 'user');
  assert.deepEqual(result.contacts.map((contact) => contact.id), ['1001']);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0][0]), /丢弃了 2 条无效命中/u);
});

test('并发超过合并上限时不丢请求、不串台', async () => {
  const gates = new Map();
  const { calls, directory } = facade({
    respond: (request) => {
      const gate = deferred();
      gates.set(request.query, gate);
      return gate.promise;
    },
  });
  const total = 70;
  const pending = Array.from({ length: total }, (_, index) => directory.search(BOT, `关键字${index}`, 'user'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, total, `每个不同关键字都必须真正打一次目录，实际 ${calls.length}`);
  for (const [query, gate] of gates) {
    const index = Number(query.replace('关键字', ''));
    gate.resolve({ contacts: [user(`${5000 + index}`, query)], complete: true, hasMore: false });
  }
  const results = await Promise.all(pending);
  assert.equal(results.length, total);
  results.forEach((result, index) => assert.equal(result.contacts[0].id, `${5000 + index}`));
});
