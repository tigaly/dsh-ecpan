import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectoryFacade, directoryChatKey } from '../src/directory.mjs';
import { createPolicyService } from '../src/service.mjs';
import { createPolicyStore } from '../src/store.mjs';

const BOT_ID = 'bot-local-1';
const SATORI_ID = 'ecpan:app';

function fakeClient({ provider = true, ready = true } = {}) {
  const calls = [];
  const entry = {
    botId: BOT_ID,
    satoriId: SATORI_ID,
    identity: { displayName: '研发助手' },
    status: { ready },
    provider: provider ? {
      async searchContacts(request) {
        calls.push(['searchContacts', request]);
        if (request.query === 'fail') {
          throw Object.assign(new Error('directory failed'), { code: 'ecpan-search-failed' });
        }
        if (request.query === 'malformed') return { contacts: null };
        if (request.scope === 'users') {
          return {
            contacts: [{
              userId: '1001', kind: 'user', name: '张三',
              label: '张三（138****0000） · 研发部 / 一组', deptName: '研发部 / 一组',
            }],
            complete: true,
            hasMore: false,
          };
        }
        return {
          contacts: [{ userId: '2002', kind: 'group', name: '项目群', label: '项目群', memberCount: 42 }],
          complete: false,
          hasMore: true,
        };
      },
    } : {},
    channel: {
      async searchUsers(keyword) {
        calls.push(['searchUsers', keyword]);
        return { users: [{ uid: '1001', name: '张三', mobile: '13800000000', deptName: '研发部' }], hasMore: false };
      },
      async searchGroups(keyword) {
        calls.push(['searchGroups', keyword]);
        return { groups: [{ groupId: '2002', name: '项目群', memberCount: 42 }], hasMore: false };
      },
      async userInfo(id) {
        calls.push(['userInfo', id]);
        if (id === 'missing') return null;
        if (id === 'throws') throw new Error('lookup failed');
        return { uid: id, name: '张三', mobile: '13800000000' };
      },
      async groupInfo(id) {
        calls.push(['groupInfo', id]);
        return { groupId: id, name: '项目群' };
      },
    },
  };
  return {
    calls,
    client: {
      list() { return [{ botId: BOT_ID, satoriId: SATORI_ID, status: { ready } }]; },
      get(id) { return id === BOT_ID ? entry : null; },
    },
  };
}

function serviceWith(client, store = createPolicyStore()) {
  return { service: createPolicyService({ store, ecpanClient: client }), store };
}

test('人搜索按用户名/手机号走 provider.searchContacts，返回可读名称与正确的私聊内部映射', async () => {
  const { calls, client } = fakeClient();
  const { service, store } = serviceWith(client);
  const result = await service.searchDirectory(BOT_ID, '13800000000', 'user');
  assert.deepEqual(calls, [['searchContacts', { query: '13800000000', scope: 'users' }]]);
  assert.equal(result.complete, true);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.contacts, [{
    id: '1001', kind: 'user', name: '张三', label: '张三（138****0000）',
    deptName: '研发部 / 一组', memberCount: null, chatKey: 'ecpan:app|u1001',
  }]);
  // DTO 中的 chatKey 只在内部用于写回；users[] 保存不带 u 前缀的 uid。
  await service.set(result.contacts[0].chatKey, {
    users: [{ id: result.contacts[0].id, canExecuteCommands: false }],
  });
  assert.deepEqual(store.get('ecpan:app|u1001').users, [{ id: '1001', canExecuteCommands: false }]);
  assert.equal(store.get(`${BOT_ID}|u1001`), null, '连接器 botId 绝不能误当成 message.chat.key 前缀');
});

test('群搜索按群名返回群名、人数和对应群会话记录键，并保留截断标记', async () => {
  const { calls, client } = fakeClient();
  const { service } = serviceWith(client);
  const result = await service.searchDirectory(BOT_ID, '项目', 'group');
  assert.deepEqual(calls, [['searchContacts', { query: '项目', scope: 'groups' }]]);
  assert.equal(result.complete, false);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.contacts, [{
    id: '2002', kind: 'group', name: '项目群', label: '项目群', deptName: null,
    memberCount: 42, chatKey: 'ecpan:app|g2002',
  }]);
  assert.equal(directoryChatKey(SATORI_ID, 'group', 'g2002'), 'ecpan:app|g2002');
  assert.equal(directoryChatKey(SATORI_ID, 'group', 'space:2002'), 'ecpan:app|gspace:2002');
});

test('provider 没有 searchContacts 时回退到同一 channel 的 searchUsers/searchGroups，不开新连接', async () => {
  const { calls, client } = fakeClient({ provider: false });
  const directory = createDirectoryFacade({ client });
  const users = await directory.search(BOT_ID, '张三', 'user');
  const groups = await directory.search(BOT_ID, '项目', 'group');
  assert.equal(users.contacts[0].label, '张三（138****0000）');
  assert.equal(users.contacts[0].chatKey, 'ecpan:app|u1001');
  assert.equal(groups.contacts[0].label, '项目群');
  assert.equal(groups.contacts[0].chatKey, 'ecpan:app|g2002');
  assert.deepEqual(calls, [['searchUsers', '张三'], ['searchGroups', '项目']]);
});

test('已保存的人/群裸 id 分别经 userInfo/groupInfo 解析为 chips 名称；单项失败不丢其它名称', async () => {
  const warnings = [];
  const { client, calls } = fakeClient();
  const directory = createDirectoryFacade({ client, logger: { warn: (...args) => warnings.push(args) } });
  const users = await directory.resolve(BOT_ID, 'user', ['1001', 'missing', 'throws', '1001']);
  const groups = await directory.resolve(BOT_ID, 'group', ['2002']);
  assert.equal(users.length, 1);
  assert.equal(users[0].label, '张三（138****0000）');
  assert.equal(users[0].chatKey, 'ecpan:app|u1001');
  assert.equal(groups[0].label, '项目群');
  assert.equal(groups[0].chatKey, 'ecpan:app|g2002');
  assert.equal(warnings.length, 1);
  assert.deepEqual(calls.filter((call) => call[0] === 'userInfo').map((call) => call[1]), ['1001', 'missing', 'throws']);
});

test('directoryBots 显示真实账号名，并保留只有离线策略的历史机器人', async () => {
  const { client } = fakeClient();
  const store = createPolicyStore();
  await store.set('ecpan:offline|u9', { freeResponse: false });
  const { service } = serviceWith(client, store);
  assert.deepEqual(service.directoryBots(), [
    { botId: BOT_ID, satoriId: SATORI_ID, label: '研发助手', connected: true, ready: true },
    { botId: null, satoriId: 'ecpan:offline', label: '未连接的云空间机器人', connected: false, ready: false },
  ]);
});

test('目录边界 fail-closed：非法范围、未知机器人、未连接与无效响应均保留明确业务码', async () => {
  const { client } = fakeClient();
  const { service } = serviceWith(client);
  await assert.rejects(service.searchDirectory(BOT_ID, '张', 'everyone'), { code: 'ecpan-policy-invalid' });
  await assert.rejects(service.searchDirectory('bot-unknown', '张', 'user'), { code: 'ecpan-policy-unknown-bot' });
  await assert.rejects(service.searchDirectory(BOT_ID, 'malformed', 'user'), { code: 'ecpan-policy-directory-unavailable' });
  await assert.rejects(service.searchDirectory(BOT_ID, 'fail', 'user'), { code: 'ecpan-search-failed' });
  const noClient = createPolicyService({ store: createPolicyStore() });
  await assert.rejects(noClient.searchDirectory(BOT_ID, '张', 'user'), { code: 'ecpan-policy-directory-unavailable' });
  assert.deepEqual(await noClient.searchDirectory(BOT_ID, '', 'user'), { contacts: [], complete: true, hasMore: false });
  assert.throws(() => directoryChatKey('', 'user', '1001'), { code: 'ecpan-policy-invalid' });
  assert.throws(() => directoryChatKey(SATORI_ID, 'user', 'bad!'), { code: 'ecpan-policy-invalid' });
});

test('未就绪的共享客户端只报告不可用，不尝试 provider 或 channel 搜索', async () => {
  const { client, calls } = fakeClient({ ready: false });
  const directory = createDirectoryFacade({ client });
  await assert.rejects(directory.search(BOT_ID, '张', 'user'), { code: 'ecpan-policy-directory-unavailable' });
  assert.deepEqual(calls, []);
});
