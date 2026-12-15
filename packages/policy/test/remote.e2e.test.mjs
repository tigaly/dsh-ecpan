import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { Context } from '@deepseek-ai/cordis';
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway';
import * as clientGateway from '@deepseek-ai/dsh-api-gateway/client';
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol';
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry';
import { EcpanPolicyPanel } from '../src/client/panel.mjs';
import { TYPERT_REMOTE } from '../src/client/remote-contribution.mjs';

const policyPlugin = process.env.POLICY_TEST_BUILT === '1'
  ? await import('../lib/index.js')
  : await import('../src/index.mjs');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BOT_ID = 'bot-local-1';
const SATORI_ID = 'ecpan:app';
const CHAT = 'ecpan:app|g456';
const DIRECT = 'ecpan:app|umember-1';
const PATCH = Object.freeze({
  mode: 'allowlist',
  users: [{ id: 'member-1', canExecuteCommands: true }],
  freeResponse: true,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

function fakeEcpanClient() {
  const calls = [];
  const entry = {
    botId: BOT_ID,
    satoriId: SATORI_ID,
    identity: { displayName: '研发助手' },
    status: { ready: true },
    provider: {
      async searchContacts({ query, scope }) {
        calls.push(['searchContacts', { query, scope }]);
        if (query === 'fail') throw Object.assign(new Error('search failed'), { code: 'ecpan-search-failed' });
        return scope === 'users' ? {
          contacts: [{
            userId: 'member-1', kind: 'user', name: '张三', label: '张三（138****0000）', deptName: '研发部',
          }],
          complete: true,
          hasMore: false,
        } : {
          contacts: [{ userId: '456', kind: 'group', name: '项目群', label: '项目群', memberCount: 12 }],
          complete: true,
          hasMore: false,
        };
      },
    },
    channel: {
      async userInfo(id) {
        calls.push(['userInfo', id]);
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
      list() { return [{ botId: BOT_ID, satoriId: SATORI_ID, status: { ready: true } }]; },
      get(id) { return id === BOT_ID ? entry : null; },
    },
  };
}

/**
 * 最小但真实的双 Context Remote 环境：Host 使用正式 TypertRegistry、
 * TypertGatewayService 和本插件；Client 使用正式 ClientRemote 与手写贡献。
 * 唯一的测试适配是 in-process Connection：它调用 Gateway 注册的真实 RPC
 * interceptor，因而不复制 Gateway 的参数校验、业务码投影或信封实现。
 */
async function createRemoteHarness(t) {
  const host = new Context();
  const client = new Context();
  t.after(async () => {
    await client.fiber.dispose();
    await host.fiber.dispose();
  });

  new TypertRegistry(host);
  host.provide('im', { sessions: {}, outputs: { register: () => () => {}, get: () => undefined } });
  host.provide('imConnector', { list: () => [] });
  host.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
  const directory = fakeEcpanClient();
  host.provide('ecpanClient', directory.client);
  let dispatch;
  host.provide('connection', {
    rpc: {
      intercept(route, claims, handler) {
        assert.equal(route, '/api');
        dispatch = (endpoint, payload, signal, peer) => {
          assert.equal(claims(endpoint), true);
          return handler(endpoint, payload, signal, peer);
        };
        return () => {};
      },
    },
  });
  new TypertGatewayService(host, {
    websocketHeartbeatIntervalMs: 2000,
    streamInboxBytes: 262144,
    streamOutboxBytes: 1048576,
    websocketCompression: 'deflate',
  });
  await host.plugin(policyPlugin);
  for (let turn = 0; dispatch === undefined && turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(typeof dispatch, 'function', 'Gateway 必须向真实 Connection 注册 /api interceptor');

  const peerLifetime = new AbortController();
  t.after(() => { peerLifetime.abort(); });
  const peer = Object.freeze({
    principal: Object.freeze({ kind: 'owner' }),
    signal: peerLifetime.signal,
    interactions: 'none',
  });

  new TypertRegistry(client);
  client.provide('connection', {
    interactions: 'none',
    isLoopback: true,
    generation: { getSnapshot: () => undefined },
    rpc: {
      call(route, endpoint, payload, signal) {
        assert.equal(route, '/api');
        return dispatch(endpoint, payload, signal, peer);
      },
      open() { throw new Error('本测试不应打开 Remote stream'); },
    },
    openWebSocket() { throw new Error('本测试不应打开 WebSocket'); },
  });
  await client.plugin(clientGateway);
  await client.remote.$mount(TYPERT_REMOTE);
  return { host, client, remote: client.remote, directory };
}

function success(result) {
  assert.equal(result?.ok, true, result?.error?.message);
  return result.value;
}

async function renderPanel(t, remote) {
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
    await new Promise((resolve) => setImmediate(resolve));
  });
  t.after(async () => {
    await TestRenderer.act(async () => { tree.unmount(); });
  });
  return tree;
}

function byTestId(tree, id) {
  return tree.root.findAll((node) => node.props?.['data-testid'] === id);
}

function visibleText(tree) {
  const walk = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(walk).join(' ');
    if (node.type === 'style') return '';
    return walk(node.children);
  };
  return walk(tree.toJSON());
}

async function search(tree, prefix, keyword) {
  await TestRenderer.act(async () => {
    byTestId(tree, `${prefix}-search-input`)[0].props.onChange({ target: { value: keyword } });
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
}

test('真实 Typert/Gateway：八个 direct 端点完成目录搜索/名称解析与策略读写，业务码跨线保留', async (t) => {
  const { host, remote, directory } = await createRemoteHarness(t);
  const markers = remoteMethods(host.ecpanPolicy);
  assert.deepEqual(markers.map((marker) => marker.method), [
    'get', 'list', 'remove', 'set', 'status', 'directoryBots', 'searchDirectory', 'resolveDirectory',
  ]);
  assert.ok(markers.every((marker) => marker.invocation.kind === 'direct'));
  assert.equal(markers.find((marker) => marker.method === 'remove').exportName, 'removeChat');

  assert.deepEqual(success(await remote.ecpanPolicy.directoryBots()), [{
    botId: BOT_ID, satoriId: SATORI_ID, label: '研发助手', connected: true, ready: true,
  }]);
  const users = success(await remote.ecpanPolicy.searchDirectory(BOT_ID, '13800000000', 'user'));
  assert.equal(users.contacts[0].label, '张三（138****0000）');
  assert.equal(users.contacts[0].chatKey, DIRECT);
  const groups = success(await remote.ecpanPolicy.searchDirectory(BOT_ID, '项目', 'group'));
  assert.equal(groups.contacts[0].label, '项目群');
  assert.equal(groups.contacts[0].chatKey, CHAT);
  const resolved = success(await remote.ecpanPolicy.resolveDirectory(BOT_ID, 'user', ['member-1']));
  assert.equal(resolved[0].label, '张三（138****0000）');
  assert.deepEqual(directory.calls.map((call) => call[0]), [
    'searchContacts', 'searchContacts', 'userInfo',
  ]);

  const unknown = await remote.ecpanPolicy.searchDirectory('bot-unknown', '张', 'user');
  assert.equal(unknown?.ok, false);
  assert.equal(unknown.error?.code, 'ecpan-policy-unknown-bot');
  const failedSearch = await remote.ecpanPolicy.searchDirectory(BOT_ID, 'fail', 'user');
  assert.equal(failedSearch?.ok, false);
  assert.equal(failedSearch.error?.code, 'ecpan-search-failed', '连接器业务码不能被折叠成 gateway/internal');
  await assert.rejects(
    host.ecpanPolicy.searchDirectory('bot-unknown', '张', 'user'),
    (error) => error?.code === 'ecpan-policy-unknown-bot' && error?.isDSHRemoteError !== true,
  );

  assert.equal(success(await remote.ecpanPolicy.status()).backend, 'memory');
  assert.equal(success(await remote.ecpanPolicy.get(CHAT)), null);
  const written = success(await remote.ecpanPolicy.set(CHAT, PATCH));
  assert.deepEqual(written, { chatKey: CHAT, ...PATCH });
  assert.deepEqual(success(await remote.ecpanPolicy.get(CHAT)), written);
  assert.deepEqual(success(await remote.ecpanPolicy.list()), [written]);
  assert.deepEqual(host.ecpanPolicy.get(CHAT), written, 'Client 写操作必须到达真实 Host store');

  const invalidPatches = [
    { users: [{ id: 'bad!', canExecuteCommands: true }] },
    { users: [{ id: 'x'.repeat(129), canExecuteCommands: true }] },
    { users: [{ id: 'member-2', canExecuteCommands: 1 }] },
    { freeResponse: 'true' },
    { steerRequiresCommand: 0 },
    { privateOnlyCommands: null },
  ];
  for (const patch of invalidPatches) {
    const refused = await remote.ecpanPolicy.set(CHAT, patch);
    assert.equal(refused?.ok, false);
    assert.equal(refused.error?.code, 'ecpan-policy-invalid');
  }
  assert.deepEqual(host.ecpanPolicy.get(CHAT), written, '任何非法写入都不能改变 Host 记录');
  await assert.rejects(
    host.ecpanPolicy.set(CHAT, { freeResponse: 1 }),
    (error) => error?.code === 'ecpan-policy-invalid'
      && error?.name === 'TypeError' && error?.isDSHRemoteError !== true,
    'Host 本地 API 保持原 TypeError；只有 wire 边界转换为 RemoteError',
  );

  assert.deepEqual(success(await remote.ecpanPolicy.removeChat(CHAT)), { chatKey: CHAT, removed: true });
  assert.equal(success(await remote.ecpanPolicy.get(CHAT)), null);
  assert.deepEqual(success(await remote.ecpanPolicy.list()), []);
});

test('真实 ClientRemote 接入人/群面板：搜索→选择→Host 映射、作用域和 ok:false 均实跑', async (t) => {
  const { host, remote } = await createRemoteHarness(t);
  const tree = await renderPanel(t, remote);
  assert.equal(byTestId(tree, 'remote-missing').length, 0);
  assert.equal(byTestId(tree, 'people-section').length, 1);
  assert.equal(byTestId(tree, 'new-chat-key').length, 0);

  await search(tree, 'direct-person', '13800000000');
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-hit-member-1')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(host.ecpanPolicy.get(DIRECT).users, [{ id: 'member-1', canExecuteCommands: false }]);

  await search(tree, 'group', '项目');
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-hit-456')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(host.ecpanPolicy.get(CHAT).mode, 'allowlist');
  assert.deepEqual(host.ecpanPolicy.get(CHAT).users, []);
  assert.match(visibleText(tree), /当前群：项目群/u);

  await search(tree, 'group-member', '张三');
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-member-hit-member-1')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(host.ecpanPolicy.get(CHAT).users, [{ id: 'member-1', canExecuteCommands: false }]);
  assert.deepEqual(host.ecpanPolicy.get(DIRECT).users, [{ id: 'member-1', canExecuteCommands: false }],
    '群内添加不能覆盖同名人的私聊记录');

  await TestRenderer.act(async () => {
    byTestId(tree, 'group-member-command-member-1')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  await TestRenderer.act(async () => {
    byTestId(tree, 'free-response')[0].props.onChange({ target: { checked: true } });
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(host.ecpanPolicy.get(CHAT), { chatKey: CHAT, ...PATCH });
  const text = visibleText(tree);
  assert.match(text, /张三（138\*\*\*\*0000）/u);
  assert.match(text, /项目群/u);
  assert.doesNotMatch(text, /ecpan:app\|g456|ecpan:app\|umember-1/u);

  await search(tree, 'direct-person', 'fail');
  assert.match(visibleText(tree), /目录搜索失败/u);
  assert.equal(byTestId(tree, 'policy-notice').length, 0, 'ok:false 搜索不能显示成功');

  await TestRenderer.act(async () => {
    byTestId(tree, 'group-remove-456')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(host.ecpanPolicy.get(CHAT), null);
  assert.equal(host.ecpanPolicy.get(DIRECT)?.users[0]?.id, 'member-1', '删除群不删除此人的私聊白名单');
});
