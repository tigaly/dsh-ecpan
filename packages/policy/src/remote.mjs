/**
 * 把 `ctx.ecpanPolicy` 暴露给 Web 面板（Typert Remote）。
 *
 * 机制照官方 `@deepseek-ai/dsh-client-ui-im-connector` 的 Host 半边：
 * 服务继承 `TypertRemoteService`（构造函数里 `bindTypertRemote` 建立 wire 绑定），
 * 每个方法在原型上留一条版本化 marker 描述符，由 Gateway 的源码模式发现。
 * 证据：`dsh-typert-protocol/src/index.ts:236-264,446-476`（描述符键名与形状）、
 * `dsh-client-ui-im-connector/lib/index.js:4,151`（官方插件同样只用装饰器 + 基类，
 * 从不 import 生成的 host 产物）。
 *
 * 本包是纯 ESM（无装饰器语法），因此直接写入同一个稳定字符串键的描述符；
 * 这也是协议包自己声明"另一个已安装副本也能读取同一组标记"的用法。
 *
 * 协议包在 Host 侧是 **可选** peer：本模块用运行时动态 import，缺它时调用方
 * 退化为普通服务（面板显示"未打通"而不是假装可用）。
 */

const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

/** 需要暴露给面板的端点（实现成员名 = 导出端点名，顺序即声明顺序）。 */
export const ECPAN_POLICY_REMOTE_METHODS = Object.freeze(['get', 'list', 'remove', 'set', 'status']);

function marker() {
  return Object.freeze({
    version: 1,
    methods: Object.freeze(ECPAN_POLICY_REMOTE_METHODS.map((method) => Object.freeze({
      method,
      invocation: Object.freeze({ kind: 'direct' }),
    }))),
  });
}

/**
 * 注册 Remote 服务。
 * @param {object} ctx - 插件 ctx（服务归属它的 fiber）。
 * @param {object} service - `createPolicyService()` 的返回值。
 * @returns {Promise<boolean>} 是否成功注册（false 表示调用方应退化为普通服务）。
 */
export async function providePolicyRemote(ctx, service) {
  const { TypertRemoteService } = await import('@deepseek-ai/dsh-typert-protocol');
  if (typeof TypertRemoteService !== 'function') return false;

  class EcpanPolicyController extends TypertRemoteService {
    constructor(host, facade) {
      super(host, 'ecpanPolicy');
      this.facade = facade;
      // 面板发出的调用必须在 Host 侧再次校验：wire 参数来自浏览器。
      this.assertFacade();
    }

    assertFacade() {
      if (!this.facade || typeof this.facade.list !== 'function') {
        throw new TypeError('ecpan-policy: the policy service is unavailable');
      }
    }

    get(chatKey) {
      this.assertFacade();
      return this.facade.get(chatKey);
    }

    list() {
      this.assertFacade();
      return this.facade.list();
    }

    set(chatKey, patch) {
      this.assertFacade();
      return this.facade.set(chatKey, patch);
    }

    remove(chatKey) {
      this.assertFacade();
      return this.facade.remove(chatKey);
    }

    status() {
      this.assertFacade();
      return this.facade.status();
    }
  }

  Object.defineProperty(EcpanPolicyController.prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: marker(),
  });
  // 实例化即注册：Cordis 的 Service 构造函数接管提供与卸载。
  new EcpanPolicyController(ctx, service);
  return true;
}
