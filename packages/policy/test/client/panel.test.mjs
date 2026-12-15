import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { EcpanPolicyPanel } from '../../src/client/panel.mjs';
import { TYPERT_REMOTE } from '../../src/client/remote-contribution.mjs';
import { en, translator, zh } from '../../src/client/locales.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const CHAT = 'ecpan:app|g456';
const DIRECT = 'ecpan:app|u1001';
const BOT = Object.freeze({
  botId: 'bot-local-1', satoriId: 'ecpan:app', label: '研发助手', connected: true, ready: true,
});
const GROUP_RECORD = Object.freeze({
  chatKey: CHAT,
  mode: 'allowlist',
  users: [{ id: 'member-1', canExecuteCommands: false }],
  freeResponse: true,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});
const DIRECT_RECORD = Object.freeze({
  chatKey: DIRECT,
  mode: 'allowlist',
  users: [{ id: '1001', canExecuteCommands: false }],
  freeResponse: false,
  steerRequiresCommand: false,
  privateOnlyCommands: false,
});
const USER_HIT = Object.freeze({
  id: '1001', kind: 'user', name: '张三', label: '张三（138****0000）', deptName: '研发部',
  memberCount: null, chatKey: DIRECT,
});
const SECOND_USER = Object.freeze({
  id: '1002', kind: 'user', name: '王五', label: '王五（137****0000）', deptName: '测试部',
  memberCount: null, chatKey: 'ecpan:app|u1002',
});
const GROUP_HIT = Object.freeze({
  id: '2002', kind: 'group', name: '项目二群', label: '项目二群', deptName: null,
  memberCount: 36, chatKey: 'ecpan:app|g2002',
});

const DEFAULTS = () => ({
  mode: 'allowlist', users: [], freeResponse: false, steerRequiresCommand: false, privateOnlyCommands: false,
});

function fakeRemote({
  records = [GROUP_RECORD, DIRECT_RECORD],
  failSet = false,
  failSearch = false,
  resolveEmpty = false,
  userHits = [USER_HIT, SECOND_USER],
} = {}) {
  const calls = [];
  const data = structuredClone(records);
  const ok = (value) => ({ ok: true, value });
  const names = {
    user: new Map([
      ['1001', ['李四', '139****0000']], ['1002', ['王五', '137****0000']], ['member-1', ['张三', '138****0000']],
    ]),
    group: new Map([['456', '项目一群'], ['2002', '项目二群']]),
  };
  const api = {
    async list() { calls.push(['list']); return ok(structuredClone(data)); },
    async status() {
      calls.push(['status']);
      return ok({ version: 1, backend: 'storage', available: true, chats: data.length, damaged: [], contractVersion: 1 });
    },
    async directoryBots() { calls.push(['directoryBots']); return ok([BOT]); },
    async searchDirectory(botId, keyword, scope) {
      calls.push(['searchDirectory', botId, keyword, scope]);
      if (failSearch) return { ok: false, error: Object.assign(new Error('search failed'), { code: 'ecpan-search-failed' }) };
      return ok({ contacts: structuredClone(scope === 'user' ? userHits : [GROUP_HIT]), complete: true, hasMore: false });
    },
    async resolveDirectory(botId, scope, ids) {
      calls.push(['resolveDirectory', botId, scope, ids]);
      if (resolveEmpty) return ok([]);
      const contacts = ids.map((id) => {
        if (scope === 'group' && names.group.has(id)) {
          return {
            id, kind: 'group', name: names.group.get(id), label: names.group.get(id), deptName: null,
            memberCount: null, chatKey: `ecpan:app|g${id}`,
          };
        }
        if (scope === 'user' && names.user.has(id)) {
          const [name, mobile] = names.user.get(id);
          return {
            id, kind: 'user', name, label: `${name}（${mobile}）`, deptName: null,
            memberCount: null, chatKey: `ecpan:app|u${id}`,
          };
        }
        return null;
      }).filter(Boolean);
      return ok(contacts);
    },
    async set(chatKey, patch) {
      calls.push(['set', chatKey, structuredClone(patch)]);
      if (failSet) return { ok: false, error: Object.assign(new Error('bad'), { code: 'ecpan-policy-invalid' }) };
      const index = data.findIndex((record) => record.chatKey === chatKey);
      const current = index >= 0 ? data[index] : { chatKey, ...DEFAULTS() };
      const written = { ...current, ...structuredClone(patch), chatKey };
      if (index >= 0) data[index] = written;
      else data.push(written);
      return ok(structuredClone(written));
    },
    async removeChat(chatKey) {
      calls.push(['remove', chatKey]);
      const index = data.findIndex((record) => record.chatKey === chatKey);
      if (index >= 0) data.splice(index, 1);
      return ok({ chatKey, removed: index >= 0 });
    },
  };
  return { calls, data, remote: { ecpanPolicy: api } };
}

async function flush() {
  await TestRenderer.act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
}

async function render(t, element) {
  let tree;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(element);
    await new Promise((resolve) => setImmediate(resolve));
  });
  await flush();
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

test('Remote 不可用时面板只显示明确提示，不呈现任何假数据', async (t) => {
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote: {} }));
  assert.equal(byTestId(tree, 'remote-missing').length, 1);
  assert.match(visibleText(tree), /Host 未暴露策略 Remote/u);
  assert.equal(byTestId(tree, 'people-section').length, 0);
  assert.equal(byTestId(tree, 'direct-person-search-input').length, 0);
});

test('mounted=false 时不读取会被 Cordis 拒绝的嵌套 Remote 属性', async (t) => {
  const remote = {};
  Object.defineProperty(remote, 'ecpanPolicy', {
    get() { throw new Error('cannot get property "remote.ecpanPolicy" without inject'); },
  });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote, mounted: false }));
  assert.equal(byTestId(tree, 'remote-missing').length, 1);
});

test('已保存的人/群以可读 chips 展示，保留群开关且页面没有任何会话键或用户 id 输入框', async (t) => {
  const { remote } = fakeRemote();
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  const text = visibleText(tree);
  assert.match(text, /人白名单（私聊）/u);
  assert.match(text, /李四（139\*\*\*\*0000）/u);
  assert.match(text, /项目一群/u);
  assert.match(text, /张三（138\*\*\*\*0000）/u);
  assert.doesNotMatch(text, /ecpan:app\|g456|ecpan:app\|u1001|member-1/u);
  assert.equal(byTestId(tree, 'new-chat-key').length, 0);
  assert.equal(byTestId(tree, `user-id-${CHAT}-0`).length, 0);
  assert.equal(byTestId(tree, 'direct-person-search-input')[0].props.placeholder, '输入人名或手机号搜索');
  assert.equal(byTestId(tree, 'group-search-input')[0].props.placeholder, '输入群名搜索');
  assert.equal(byTestId(tree, 'group-mode')[0].props.value, 'allowlist');
  assert.equal(byTestId(tree, 'free-response')[0].props.checked, true);
  assert.equal(byTestId(tree, 'steer')[0].props.checked, false);
  assert.equal(byTestId(tree, 'private-only')[0].props.checked, false);
});

test('按人名/手机号搜索并选择后，人写入对应私聊记录 users[]，默认仅对话', async (t) => {
  const { remote, calls, data } = fakeRemote({ records: [] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'direct-person', '13800000000');
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 1);
  assert.match(visibleText(tree), /张三（138\*\*\*\*0000）/u);
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-hit-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.find((call) => call[0] === 'set'), [
    'set', DIRECT, { users: [{ id: '1001', canExecuteCommands: false }] },
  ]);
  assert.deepEqual(data[0].users, [{ id: '1001', canExecuteCommands: false }]);
  assert.equal(data[0].chatKey, DIRECT);
  assert.doesNotMatch(visibleText(tree), /ecpan:app\|u1001/u);
});

test('按群名搜索并选择后，只创建该群的默认全拒绝记录并选中当前群', async (t) => {
  const { remote, calls, data } = fakeRemote({ records: [] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'group', '项目');
  assert.match(visibleText(tree), /项目二群/u);
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-hit-2002')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.find((call) => call[0] === 'set'), [
    'set', 'ecpan:app|g2002', DEFAULTS(),
  ]);
  assert.equal(data[0].chatKey, 'ecpan:app|g2002');
  assert.equal(byTestId(tree, 'current-group').length, 1);
  assert.match(visibleText(tree), /当前群：项目二群/u);
});

test('群内选人写当前群 users[]，绝不误用该搜索命中自带的私聊 chatKey', async (t) => {
  const initial = { ...GROUP_RECORD, users: [] };
  const { remote, calls, data } = fakeRemote({ records: [initial] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'group-member', '张三');
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-member-hit-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.find((call) => call[0] === 'set'), [
    'set', CHAT, { users: [{ id: '1001', canExecuteCommands: false }] },
  ]);
  assert.equal(data.some((record) => record.chatKey === DIRECT), false);
  assert.deepEqual(data[0].users, [{ id: '1001', canExecuteCommands: false }]);
  assert.match(visibleText(tree), /作用范围：仅此群/u);
});

test('同一个人要在两个群生效时分别添加，两条群记录互不隐式联动', async (t) => {
  const second = { ...GROUP_RECORD, chatKey: 'ecpan:app|g2002', users: [] };
  const first = { ...GROUP_RECORD, users: [] };
  const { remote, data } = fakeRemote({ records: [first, second] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'group-member', '张三');
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-member-hit-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(data.find((record) => record.chatKey === CHAT).users, [{ id: '1001', canExecuteCommands: false }]);
  assert.deepEqual(data.find((record) => record.chatKey === 'ecpan:app|g2002').users, []);

  const groupChip = byTestId(tree, 'group-chip-2002')[0];
  const select = groupChip.findAll((node) => node.props?.['aria-label'] === '配置群 项目二群')[0];
  await TestRenderer.act(async () => { select.props.onClick(); });
  await search(tree, 'group-member', '张三');
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-member-hit-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(data.find((record) => record.chatKey === 'ecpan:app|g2002').users, [
    { id: '1001', canExecuteCommands: false },
  ]);
});

test('↑↓/Enter 选择真实目录命中，Escape 关闭结果；重复人被去重且不能重复添加', async (t) => {
  const { remote, data } = fakeRemote({ records: [] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'direct-person', '用户');
  let input = byTestId(tree, 'direct-person-search-input')[0];
  await TestRenderer.act(async () => {
    input.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  });
  input = byTestId(tree, 'direct-person-search-input')[0];
  assert.match(input.props['aria-activedescendant'], /1002$/u);
  await TestRenderer.act(async () => {
    input.props.onKeyDown({ key: 'Enter', preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(data[0].chatKey, 'ecpan:app|u1002');

  await search(tree, 'direct-person', '用户');
  input = byTestId(tree, 'direct-person-search-input')[0];
  assert.equal(byTestId(tree, 'direct-person-hit-1002').length, 0, '已添加者从建议中去重');
  await TestRenderer.act(async () => {
    input.props.onKeyDown({ key: 'Escape', preventDefault() {} });
  });
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 0);
});

test('结果全部是已添加人时显示去重提示，不产生任何写入', async (t) => {
  const { remote, calls } = fakeRemote({ records: [DIRECT_RECORD], userHits: [USER_HIT] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'direct-person', '张三');
  assert.match(visibleText(tree), /搜索结果里的人已在当前作用范围中/u);
  assert.equal(calls.some((call) => call[0] === 'set'), false);
});

test('命令权限、群开关与 chips 删除都立即写回；群内删人保留群记录', async (t) => {
  const { remote, calls, data } = fakeRemote();
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-command-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.find((call) => call[0] === 'set'), [
    'set', DIRECT, { users: [{ id: '1001', canExecuteCommands: true }] },
  ]);
  await TestRenderer.act(async () => {
    byTestId(tree, 'steer')[0].props.onChange({ target: { checked: true } });
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(data.find((record) => record.chatKey === CHAT).steerRequiresCommand, true);
  await TestRenderer.act(async () => {
    byTestId(tree, 'group-member-remove-member-1')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(data.find((record) => record.chatKey === CHAT).users, []);
  assert.equal(data.some((record) => record.chatKey === CHAT), true);
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-remove-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(data.some((record) => record.chatKey === DIRECT), false);
});

test('旧私聊多 users[] 全部可见且权限独立；移除一人只更新该项，不连带删除其他人', async (t) => {
  const legacy = {
    ...DIRECT_RECORD,
    users: [{ id: '1001', canExecuteCommands: false }, { id: '1002', canExecuteCommands: true }],
  };
  const { remote, calls, data } = fakeRemote({ records: [legacy] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  assert.equal(byTestId(tree, 'direct-person-chip-1001').length, 1);
  assert.equal(byTestId(tree, 'direct-person-chip-1002').length, 1);
  assert.match(visibleText(tree), /李四（139\*\*\*\*0000）/u);
  assert.match(visibleText(tree), /王五（137\*\*\*\*0000）/u);
  assert.match(visibleText(tree), /所在私聊：李四（139\*\*\*\*0000）/u);
  assert.equal(byTestId(tree, 'direct-person-command-1002')[0].props['aria-pressed'], true);

  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-command-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(data[0].users, [
    { id: '1001', canExecuteCommands: true }, { id: '1002', canExecuteCommands: true },
  ]);

  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-remove-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.filter((call) => call[0] === 'remove'), [], '多人记录绝不能 removeChat');
  assert.deepEqual(calls.filter((call) => call[0] === 'set').at(-1), [
    'set', DIRECT, { users: [{ id: '1002', canExecuteCommands: true }] },
  ]);
  assert.equal(data[0].chatKey, DIRECT);
  assert.deepEqual(data[0].users, [{ id: '1002', canExecuteCommands: true }]);
  assert.equal(byTestId(tree, 'direct-person-chip-1002').length, 1);

  // 只剩这一项时才删除记录，此时不存在被隐藏或连带删除的其他用户。
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-remove-1002')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.filter((call) => call[0] === 'remove').at(-1), ['remove', DIRECT]);
  assert.equal(data.length, 0);
});

test('同一 uid 出现在多条旧私聊时按可读作用域分别显示，删除其中一条不影响另一条', async (t) => {
  const first = { ...DIRECT_RECORD, users: [{ id: '1002', canExecuteCommands: false }] };
  const second = {
    ...DIRECT_RECORD, chatKey: 'ecpan:app|u1002', users: [{ id: '1002', canExecuteCommands: true }],
  };
  const { remote, calls, data } = fakeRemote({ records: [first, second] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  assert.equal(byTestId(tree, 'direct-person-chip-ecpan:app|u1001=>1002').length, 1);
  assert.equal(byTestId(tree, 'direct-person-chip-ecpan:app|u1002=>1002').length, 1);
  assert.match(visibleText(tree), /所在私聊：李四（139\*\*\*\*0000）/u);
  assert.match(visibleText(tree), /所在私聊：王五（137\*\*\*\*0000）/u);

  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-remove-ecpan:app|u1001=>1002')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.filter((call) => call[0] === 'remove').at(-1), ['remove', DIRECT]);
  assert.equal(data.some((record) => record.chatKey === DIRECT), false);
  assert.deepEqual(data.find((record) => record.chatKey === 'ecpan:app|u1002').users, [
    { id: '1002', canExecuteCommands: true },
  ]);
  assert.equal(byTestId(tree, 'direct-person-chip-1002').length, 1);
});

test('空私聊旧记录保留唯一可见对象，安全删除时不影响其他私聊', async (t) => {
  const empty = { ...DIRECT_RECORD, users: [] };
  const other = {
    ...DIRECT_RECORD, chatKey: 'ecpan:app|u1002', users: [{ id: '1002', canExecuteCommands: true }],
  };
  const { remote, calls, data } = fakeRemote({ records: [empty, other] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  assert.equal(byTestId(tree, 'direct-person-chip-1001').length, 1);
  assert.equal(byTestId(tree, 'direct-person-chip-1002').length, 1);
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-remove-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.filter((call) => call[0] === 'remove').at(-1), ['remove', DIRECT]);
  assert.equal(data.length, 1);
  assert.equal(data[0].chatKey, 'ecpan:app|u1002');
  assert.deepEqual(data[0].users, [{ id: '1002', canExecuteCommands: true }]);
});

test('RemoteResult ok:false 不当作成功，显示按 code 分类的中文错误且不刷新', async (t) => {
  const { remote, calls } = fakeRemote({ records: [DIRECT_RECORD], failSet: true });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await TestRenderer.act(async () => {
    byTestId(tree, 'direct-person-command-1001')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.equal(byTestId(tree, 'policy-failure').length, 1);
  assert.match(visibleText(tree), /Host 判定输入非法/u);
  assert.equal(byTestId(tree, 'policy-notice').length, 0);
  assert.equal(calls.filter((call) => call[0] === 'list').length, 1, '失败写入后不能再按成功刷新');
});

test('搜索 ok:false 显示目录错误，不生成可选择项或成功提示', async (t) => {
  const { remote } = fakeRemote({ records: [], failSearch: true });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  await search(tree, 'direct-person', '张三');
  assert.match(visibleText(tree), /目录搜索失败/u);
  assert.equal(byTestId(tree, 'direct-person-hit-1001').length, 0);
  assert.equal(byTestId(tree, 'policy-notice').length, 0);
});

test('名称缺失时明确标注未识别，不把纯 id 伪装成已解析名字', async (t) => {
  const { remote } = fakeRemote({ records: [GROUP_RECORD], resolveEmpty: true });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  const text = visibleText(tree);
  assert.match(text, /未识别群（456）/u);
  assert.match(text, /未识别用户（member-1）/u);
});

test('无法映射的旧记录不显示原始 chatKey，只允许显式删除而不自动改写', async (t) => {
  const legacy = { ...GROUP_RECORD, chatKey: 'ecpan:app|custom:old' };
  const { remote, calls } = fakeRemote({ records: [legacy] });
  const tree = await render(t, React.createElement(EcpanPolicyPanel, { locale: 'zh', remote }));
  assert.match(visibleText(tree), /未识别的旧会话 1/u);
  assert.doesNotMatch(visibleText(tree), /custom:old/u);
  await TestRenderer.act(async () => {
    byTestId(tree, 'remove-legacy-0')[0].props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  });
  assert.deepEqual(calls.find((call) => call[0] === 'remove'), ['remove', 'ecpan:app|custom:old']);
});

test('Remote 产物声明八个端点，目录方法避开 Cordis 保留名且参数顺序固定', () => {
  assert.equal(TYPERT_REMOTE.package, '@tigaly/dsh-ecpan-policy');
  const descriptors = [...TYPERT_REMOTE.descriptors];
  assert.deepEqual(
    descriptors.map((descriptor) => `${descriptor.namespace}/${descriptor.method}`).sort(),
    [
      'ecpanPolicy/directoryBots', 'ecpanPolicy/get', 'ecpanPolicy/list', 'ecpanPolicy/removeChat',
      'ecpanPolicy/resolveDirectory', 'ecpanPolicy/searchDirectory', 'ecpanPolicy/set', 'ecpanPolicy/status',
    ],
  );
  for (const descriptor of descriptors) {
    assert.equal(descriptor.invocation.kind, 'direct');
    assert.equal(['remove', 'name', 'start', 'stop', 'close'].includes(descriptor.method), false);
  }
  assert.deepEqual(descriptors.find((descriptor) => descriptor.method === 'set').parameters.map((parameter) => parameter.name), ['chatKey', 'patch']);
  assert.deepEqual(
    descriptors.find((descriptor) => descriptor.method === 'searchDirectory').parameters.map((parameter) => parameter.name),
    ['botId', 'keyword', 'scope'],
  );
  assert.deepEqual(
    descriptors.find((descriptor) => descriptor.method === 'resolveDirectory').parameters.map((parameter) => parameter.name),
    ['botId', 'scope', 'ids'],
  );
});

test('字典覆盖两种语言，并对未知语言回落到中文', () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.equal(translator('zh-CN')('title'), '云空间人与群白名单');
  assert.equal(translator('en-US')('title'), 'Cloud Space allowlists');
  assert.equal(translator('fr')('title'), '云空间人与群白名单');
  assert.equal(translator('zh')('statusLine', { chats: 2 }), '共 2 条底层会话记录。');
});
