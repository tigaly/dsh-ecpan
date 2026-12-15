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
    'ecpanPolicy/remove': {
      service: 'ecpanPolicy',
      description: '删除一条会话策略，返回是否真的删掉了。',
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
  },
}, z);

export default TYPERT_REMOTE;
