import { createEcpanCloudManagement } from './cloud/management.mjs';
import { ERROR_CODE_VALUES } from './contract/index.mjs';

const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

/** Browser-callable methods. All other cloud methods stay Host-only. */
export const ECPAN_CLOUD_REMOTE_METHODS = Object.freeze([
  'status',
  'account',
  'settingsGet',
  'settingsSet',
  'grantsList',
  'grantsCreate',
  'grantsUpdate',
  'grantsRevoke',
  'grantsConfirm',
  'groupsSearch',
  'groupsResolve',
]);

function marker() {
  return Object.freeze({
    version: 1,
    methods: Object.freeze(ECPAN_CLOUD_REMOTE_METHODS.map((method) => Object.freeze({
      method,
      invocation: Object.freeze({ kind: 'direct' }),
    }))),
  });
}

/**
 * Publish the complete Host service, with a small management surface marked for
 * Remote. If the optional protocol peer is absent the caller publishes the plain
 * service instead, so all non-UI cloud consumers continue to work.
 */
export async function provideEcpanCloudRemote(ctx, service) {
  const { RemoteError, TypertRemoteService } = await import('@deepseek-ai/dsh-typert-protocol');
  if (typeof TypertRemoteService !== 'function') return null;

  class EcpanCloudController extends TypertRemoteService {
    constructor(host, facade) {
      super(host, 'ecpanCloud');
      this.facade = facade;
      this.management = createEcpanCloudManagement(facade);
      // Preserve every existing Host consumer. Only the listed prototype methods
      // carry Remote markers; the facades below are not browser-callable merely
      // because they are properties of this service.
      this.contractVersion = facade.contractVersion;
      this.drive = facade.drive;
      this.groups = facade.groups;
      this.knowledge = facade.knowledge;
      this.contacts = facade.contacts;
      this.collaboration = facade.collaboration;
      this.wps = facade.wps;
      this.artifacts = facade.artifacts;
      this.settings = facade.settings;
      this.grants = facade.grants;
      this._internals = facade._internals;
    }

    describe() { return this.facade.describe(); }
    capabilities(call) { return this.facade.capabilities(call); }
    capabilityReport() { return this.facade.capabilityReport(); }
    close() { return this.facade.close(); }

    translateError(error, remote) {
      if (!remote || error?.isDSHRemoteError === true || !ERROR_CODE_VALUES.includes(error?.code)) return error;
      // Connection preserves RemoteError but folds an ordinary CloudError into
      // gateway/internal. Convert only in the Gateway-derived invocation so the
      // original Host API keeps throwing its original CloudError class.
      return new RemoteError(error.code, error.message, {
        ...(error.reason === undefined ? {} : { reason: error.reason }),
        ...(error.providerCode === undefined ? {} : { providerCode: error.providerCode }),
      }, { cause: error });
    }

    invoke(operation) {
      const remote = this.ctx.invocation !== undefined;
      try {
        const result = operation();
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
          return Promise.resolve(result).catch((error) => { throw this.translateError(error, remote); });
        }
        return result;
      } catch (error) {
        throw this.translateError(error, remote);
      }
    }

    status() { return this.invoke(() => this.management.status()); }
    account(providerId) {
      // Preserve the original Host call `account({})` for a single connected
      // provider. Browser calls use the explicit string declared by Remote.
      if (providerId === undefined || (providerId && typeof providerId === 'object' && providerId.providerId === undefined)) {
        return this.invoke(() => this.facade.account(providerId ?? {}));
      }
      const selected = typeof providerId === 'string' ? providerId : providerId?.providerId;
      return this.invoke(() => this.management.account(selected));
    }
    settingsGet(providerId) { return this.invoke(() => this.management.settingsGet(providerId)); }
    settingsSet(providerId, config) { return this.invoke(() => this.management.settingsSet(providerId, config)); }
    grantsList(providerId) { return this.invoke(() => this.management.grantsList(providerId)); }
    grantsCreate(providerId, draft) { return this.invoke(() => this.management.grantsCreate(providerId, draft)); }
    grantsUpdate(providerId, grantId, patch, expectedRevision) {
      return this.invoke(() => this.management.grantsUpdate(providerId, grantId, patch, expectedRevision));
    }
    grantsRevoke(providerId, grantId, expectedRevision) {
      return this.invoke(() => this.management.grantsRevoke(providerId, grantId, expectedRevision));
    }
    grantsConfirm(providerId, grantId, expectedRevision, allowProviderMapping) {
      return this.invoke(() => this.management.grantsConfirm(providerId, grantId, expectedRevision, allowProviderMapping));
    }
    groupsSearch(providerId, keyword) { return this.invoke(() => this.management.groupsSearch(providerId, keyword)); }
    groupsResolve(providerId, groupIds) { return this.invoke(() => this.management.groupsResolve(providerId, groupIds)); }
  }

  Object.defineProperty(EcpanCloudController.prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: marker(),
  });
  return new EcpanCloudController(ctx, service);
}

export { createEcpanCloudManagement } from './cloud/management.mjs';
