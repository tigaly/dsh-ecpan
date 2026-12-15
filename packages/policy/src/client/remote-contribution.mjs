import { z } from 'zod';
import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info';

/**
 * 手写的 Host-for-Client Remote 产物（相当于 Typert 生成器输出）。
 *
 * 形状逐字段照官方生成产物：`createTypertRemoteInfo({ package, methods }, z)`，
 * 每个端点带 `service / description / invocation / parameters[{codec,strictCodec}] / result`。
 * 证据：`@deepseek-ai/dsh-client-ui-im-connector/lib/typert.remote-client.js:329-583`。
 *
 * 之所以手写而不是跑生成器：本包是纯 ESM（无 TS 源码），生成器只分析 TS FaceModel。
 * 端点必须与 Host 侧 `ECPAN_POLICY_REMOTE_METHODS` 一一对应，否则调用会落到不存在的方法上。
 */

export const ECPAN_POLICY_REMOTE_PACKAGE = '@tigaly/dsh-ecpan-policy';
export const ECPAN_POLICY_NAMESPACE = 'ecpanPolicy';

const MODE = () => z.union([z.literal('allowlist'), z.literal('open')]);
const USER = () => z.object({ id: z.string(), canExecuteCommands: z.boolean() });
const RECORD = () => z.object({
  chatKey: z.string(),
  mode: MODE(),
  users: z.array(USER()),
  freeResponse: z.boolean(),
  steerRequiresCommand: z.boolean(),
  privateOnlyCommands: z.boolean(),
});
const PATCH = () => z.object({
  mode: MODE(),
  users: z.array(USER()),
  freeResponse: z.boolean(),
  steerRequiresCommand: z.boolean(),
  privateOnlyCommands: z.boolean(),
}).partial();
const STRING = () => z.string();
const STATUS = () => z.object({
  version: z.number(),
  backend: z.union([z.literal('memory'), z.literal('storage')]),
  available: z.boolean(),
  chats: z.number(),
  damaged: z.array(z.string()),
  contractVersion: z.number(),
});
const CONTACT = () => z.object({
  id: z.string(),
  kind: z.union([z.literal('user'), z.literal('group')]),
  name: z.string().nullable(),
  label: z.string(),
  deptName: z.string().nullable(),
  memberCount: z.number().nullable(),
  // 仅作为选中后的内部写回句柄；面板从不把它渲染成输入框或标题。
  chatKey: z.string(),
});
const DIRECTORY_BOT = () => z.object({
  botId: z.string().nullable(),
  satoriId: z.string(),
  label: z.string(),
  connected: z.boolean(),
  ready: z.boolean(),
});
const DIRECTORY_SEARCH = () => z.object({
  contacts: z.array(CONTACT()),
  complete: z.boolean(),
  hasMore: z.boolean(),
});
const DIRECTORY_SCOPE = () => z.union([z.literal('user'), z.literal('group')]);

function codec(create, { jsonSchema, jsonSchemaError, description } = {}) {
  return {
    mode: 'strict',
    typeSymbol: `${ECPAN_POLICY_REMOTE_PACKAGE}#remote`,
    create,
    ...(description === undefined ? {} : { description }),
    ...(jsonSchema === undefined ? {} : { jsonSchema }),
    ...(jsonSchemaError === undefined ? {} : { jsonSchemaError }),
  };
}

function parameter(name, description, create, projection) {
  return {
    name,
    description,
    source: 'json',
    codec: codec(create, projection),
    strictCodec: codec(create, projection),
  };
}

const patchSchema =
  'typert tool schema: a partial object of the five policy fields is not representable as a single tool schema';
const listSchema =
  'typert tool schema: selected dictionaries require string keys and unconstrained JSON values';

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: ECPAN_POLICY_REMOTE_PACKAGE,
  methods: {
    'ecpanPolicy/get': {
      service: 'ecpanPolicy',
      description: '一条会话的策略记录；未配置返回 null。',
      invocation: { kind: 'direct' },
      parameters: [parameter('chatKey', '官方会话键。', STRING, { jsonSchema: { type: 'string' } })],
      result: codec(RECORD, { jsonSchemaError: listSchema, description: '策略记录或 null。' }),
    },
    'ecpanPolicy/list': {
      service: 'ecpanPolicy',
      description: '全部已配置会话。',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(() => z.array(RECORD()), { jsonSchemaError: listSchema, description: '策略记录数组。' }),
    },
    'ecpanPolicy/removeChat': {
      service: 'ecpanPolicy',
      description: '删除一条会话策略，返回是否真的删掉了。Host 实现名为 remove；remove 是 Cordis Service 保留名，因此线端点使用 removeChat。',
      invocation: { kind: 'direct' },
      parameters: [parameter('chatKey', '官方会话键。', STRING, { jsonSchema: { type: 'string' } })],
      result: codec(() => z.object({ chatKey: z.string(), removed: z.boolean() }), { jsonSchemaError: listSchema }),
    },
    'ecpanPolicy/set': {
      service: 'ecpanPolicy',
      description: '新增或补丁合并一条会话策略，返回写入后的记录。',
      invocation: { kind: 'direct' },
      parameters: [
        parameter('chatKey', '官方会话键。', STRING, { jsonSchema: { type: 'string' } }),
        parameter('patch', '要写入的字段。', PATCH, { jsonSchemaError: patchSchema }),
      ],
      result: codec(RECORD, { jsonSchemaError: listSchema }),
    },
    'ecpanPolicy/status': {
      service: 'ecpanPolicy',
      description: '只读诊断：存储后端、条数与损坏记录。',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(STATUS, { jsonSchemaError: listSchema }),
    },
    'ecpanPolicy/directoryBots': {
      service: 'ecpanPolicy',
      description: '列出可用于人/群白名单的共享云空间机器人；离线配置也保留可见。',
      invocation: { kind: 'direct' },
      parameters: [],
      result: codec(() => z.array(DIRECTORY_BOT()), { jsonSchemaError: listSchema }),
    },
    'ecpanPolicy/searchDirectory': {
      service: 'ecpanPolicy',
      description: '按人名/手机号搜索用户，或按群名搜索群；只读复用 ctx.ecpanClient。',
      invocation: { kind: 'direct' },
      parameters: [
        parameter('botId', '连接器本地机器人 id，只用于找到共享客户端。', STRING, { jsonSchema: { type: 'string' } }),
        parameter('keyword', '人名、手机号或群名关键字。', STRING, { jsonSchema: { type: 'string' } }),
        parameter('scope', 'user 或 group。', DIRECTORY_SCOPE, { jsonSchema: { type: 'string', enum: ['user', 'group'] } }),
      ],
      result: codec(DIRECTORY_SEARCH, { jsonSchemaError: listSchema }),
    },
    'ecpanPolicy/resolveDirectory': {
      service: 'ecpanPolicy',
      description: '把已保存的用户/群裸 id 解析为面板上的可读名称。',
      invocation: { kind: 'direct' },
      parameters: [
        parameter('botId', '连接器本地机器人 id，只用于找到共享客户端。', STRING, { jsonSchema: { type: 'string' } }),
        parameter('scope', 'user 或 group。', DIRECTORY_SCOPE, { jsonSchema: { type: 'string', enum: ['user', 'group'] } }),
        parameter('ids', '待解析的裸 id 列表。', () => z.array(z.string()), { jsonSchema: { type: 'array', items: { type: 'string' } } }),
      ],
      result: codec(() => z.array(CONTACT()), { jsonSchemaError: listSchema }),
    },
  },
}, z);

export default TYPERT_REMOTE;
