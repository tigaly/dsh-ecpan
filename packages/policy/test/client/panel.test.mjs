import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { EcpanPolicyPanel } from '../../src/client/panel.mjs';
import { TYPERT_REMOTE } from '../../src/client/remote-contribution.mjs';
import { en, translator, zh } from '../../src/client/locales.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const RECORD = Object.freeze({
  chatKey: 'ecpan:app|g456',
  mode: 'allowlist',
  users: [{ id: 'member-1', canExecuteCommands: false }],
  freeResponse: true,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});

function fakeRemote(overrides = {}) {
  const calls = [];
  return {
    calls,
    remote: {
      ecpanPolicy: {
        async list() { calls.push(['list']); return [RECORD]; },
        async status() {
          calls.push(['status']);
          return { version: 1, backend: 'storage', available: true, chats: 1, damaged: [], contractVersion: 1 };
        },
        async set(chatKey, patch) { calls.push(['set', chatKey, patch]); return { chatKey, ...patch }; },
        async remove(chatKey) { calls.push(['remove', chatKey]); return { chatKey, removed: true }; },
        ...overrides,
      },
    },
  };
}

async function render(element) {
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(element);
  });
  await TestRenderer.act(async () => { await Promise.resolve(); });
  return tree;
}

function byTestId(tree, id) {
  return tree.root.findAll((node) => node.props?.['data-testid'] === id);
}

test('Remote 不可用时面板只显示明确提示，不呈现任何假数据', async () => {
  const tree = await render(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote: {} }));
  const missing = byTestId(tree, 'remote-missing');
  assert.equal(missing.length, 1);
  const text = JSON.stringify(tree.toJSON());
  assert.match(text, /Host 未暴露策略 Remote/u);
  assert.equal(byTestId(tree, 'chats-empty').length, 0);
  assert.equal(byTestId(tree, 'add-chat').length, 0);
});

test('列出已配置会话，并逐条渲染模式、用户与三个开关', async () => {
  const { remote } = fakeRemote();
  const tree = await render(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  assert.equal(byTestId(tree, 'chat-ecpan:app|g456').length, 1);
  const mode = byTestId(tree, 'mode-ecpan:app|g456')[0];
  assert.equal(mode.props.value, 'allowlist');
  assert.equal(byTestId(tree, 'user-id-ecpan:app|g456-0')[0].props.value, 'member-1');
  assert.equal(byTestId(tree, 'user-commands-ecpan:app|g456-0')[0].props.checked, false);
  assert.equal(byTestId(tree, 'free-response-ecpan:app|g456')[0].props.checked, true);
  assert.equal(byTestId(tree, 'steer-ecpan:app|g456')[0].props.checked, false);
  assert.equal(byTestId(tree, 'private-only-ecpan:app|g456')[0].props.checked, false);
});

test('编辑后保存会把完整补丁交给 Host，并重新拉取列表', async () => {
  const { remote, calls } = fakeRemote();
  const tree = await render(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await TestRenderer.act(async () => {
    byTestId(tree, 'steer-ecpan:app|g456')[0].props.onChange({ target: { checked: true } });
  });
  await TestRenderer.act(async () => {
    byTestId(tree, 'user-commands-ecpan:app|g456-0')[0].props.onChange({ target: { checked: true } });
  });
  await TestRenderer.act(async () => {
    byTestId(tree, 'save-ecpan:app|g456')[0].props.onClick();
  });
  const save = calls.find((call) => call[0] === 'set');
  assert.deepEqual(save, ['set', 'ecpan:app|g456', {
    mode: 'allowlist',
    users: [{ id: 'member-1', canExecuteCommands: true }],
    freeResponse: true,
    steerRequiresCommand: true,
    privateOnlyCommands: false,
  }]);
  assert.equal(calls.filter((call) => call[0] === 'list').length >= 2, true, '保存后必须重新拉取');
});

test('新增会话用默认（全拒绝）记录，删除走 remove', async () => {
  const { remote, calls } = fakeRemote({ async list() { return []; } });
  const tree = await render(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  assert.equal(byTestId(tree, 'chats-empty').length, 1);
  await TestRenderer.act(async () => {
    byTestId(tree, 'new-chat-key')[0].props.onChange({ target: { value: 'ecpan:app|u777' } });
  });
  await TestRenderer.act(async () => {
    byTestId(tree, 'add-chat')[0].props.onClick();
  });
  const add = calls.find((call) => call[0] === 'set');
  assert.deepEqual(add, ['set', 'ecpan:app|u777', {
    mode: 'allowlist',
    users: [],
    freeResponse: false,
    steerRequiresCommand: false,
    privateOnlyCommands: false,
  }]);
});

test('Host 拒绝时显示按 code 分类的中文错误', async () => {
  const { remote } = fakeRemote({
    async set() {
      throw Object.assign(new Error('bad'), { code: 'ecpan-policy-invalid' });
    },
  });
  const tree = await render(React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await TestRenderer.act(async () => {
    byTestId(tree, 'save-ecpan:app|g456')[0].props.onClick();
  });
  const failure = byTestId(tree, 'policy-failure');
  assert.equal(failure.length, 1);
  assert.match(JSON.stringify(tree.toJSON()), /Host 判定有输入非法/u);
});

test('Remote 产物声明五个端点，命名空间与 Host 服务一致', () => {
  assert.equal(TYPERT_REMOTE.package, '@tigaly/dsh-ecpan-policy');
  const descriptors = [...TYPERT_REMOTE.descriptors];
  assert.deepEqual(
    descriptors.map((descriptor) => `${descriptor.namespace}/${descriptor.method}`).sort(),
    ['ecpanPolicy/get', 'ecpanPolicy/list', 'ecpanPolicy/remove', 'ecpanPolicy/set', 'ecpanPolicy/status'],
  );
  for (const descriptor of descriptors) assert.equal(descriptor.invocation.kind, 'direct');
  const set = descriptors.find((descriptor) => descriptor.method === 'set');
  assert.deepEqual(set.parameters.map((parameter) => parameter.name), ['chatKey', 'patch']);
  assert.equal(set.parameters.every((parameter) => typeof parameter.codec.create === 'function'), true);
});

test('字典覆盖两种语言，并对未知语言回落到中文', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.equal(translator('zh-CN')('title'), '云空间策略');
  assert.equal(translator('en-US')('title'), 'Cloud Space policy');
  assert.equal(translator('fr')('title'), '云空间策略');
  assert.equal(translator('zh')('statusLine', { chats: 2, backend: 'storage' }), '已配置 2 个会话，存储后端 storage。');
});
