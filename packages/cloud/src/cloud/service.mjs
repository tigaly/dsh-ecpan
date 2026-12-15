import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

import {
  CONTRACT_VERSION,
  CloudError,
  SCOPES,
  createCallContext,
  createCloudEnvelope,
  createCoverage,
  createResourceRef,
  isCloudError,
} from '../contract/index.mjs';
import { evaluateCloudAccess } from './config.mjs';
import { NEEDS_ACCOUNT_CONFIRMATION, normalizeCloudResource } from './grants.mjs';
import {
  KNOWLEDGE_LIMITS,
  ScanBudget,
  knowledgeRootId,
  knowledgeRootsFromGrant,
  scanKnowledgeRoot,
} from './knowledge.mjs';
import { RateLimiter } from './limits.mjs';
import { buildMigrationReport } from './migration.mjs';
import { TransportRegistry, normalizeTransportPage } from './transport.mjs';
import {
  createArtifact,
  createCitation,
  createContentHash,
  createRevision,
  isCloudError as isVendorCloudError,
} from '../../vendor/ecpan-cloud/contract/src/index.js';
import { resolveDownloadTempRoot } from '../../vendor/ecpan-cloud/core/src/download.js';

/**
 * `ctx.ecpanCloud` — cloud content on top of the one shared connection.
 *
 * ## Shape of a call
 * ```
 * execute: ready → handle(identity + epoch) → resource → domain → Grant → rate
 *          → audit(started) → operation → audit(success) → envelope
 * ```
 * The order is the legacy one (`service.mjs:413-588`), because each step is a
 * gate: a domain switch can never be bypassed by a Grant, a Grant can never be
 * bypassed by a domain switch, and an audit line exists before the provider is
 * touched.
 *
 * ## What is served, and what is refused
 * Reads go through either (a) `ctx.ecpanClient`'s restricted channel
 * (`contacts.*`) or (b) this plugin's `ctx.ecpanCloudTransport` (drive, groups,
 * collaboration, WPS and knowledge). Writes and the IM Turn track answer with a
 * named code:
 *
 * - `ecpan-cloud-capability-not-implemented` — no implementation exists here;
 * - `ecpan-cloud-transport-unavailable` — implementation exists but the page
 *   transport was never published;
 * - `ecpan-cloud-unavailable` — the shared client itself is gone.
 *
 * None of them returns an empty success. That distinction is the whole point of
 * `docs/CONTRACT.md` "所有不支持能力必须明确失败，不得伪造回执或静默成功".
 */

const IMPLEMENTED_OPERATIONS = Object.freeze({
  'contacts.search': Object.freeze({ domain: 'collaboration', scope: SCOPES.CONTACTS_READ, transport: false }),
  'contacts.get': Object.freeze({ domain: 'collaboration', scope: SCOPES.CONTACTS_READ, transport: false }),
  'drive.list': Object.freeze({ domain: 'drive', scope: SCOPES.DRIVE_READ, transport: true }),
  'drive.info': Object.freeze({ domain: 'drive', scope: SCOPES.DRIVE_READ, transport: true }),
  'drive.parents': Object.freeze({ domain: 'drive', scope: SCOPES.DRIVE_READ, transport: true }),
  'drive.capacity': Object.freeze({ domain: 'drive', scope: SCOPES.DRIVE_READ, transport: true }),
  'drive.read': Object.freeze({ domain: 'drive', scope: SCOPES.DRIVE_READ, transport: true }),
  'drive.download': Object.freeze({ domain: 'drive', scope: SCOPES.DRIVE_READ, transport: true }),
  'groups.list': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.listFiles': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.listDirectories': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.path': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.getPath': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.getFile': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.read': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'groups.download': Object.freeze({ domain: 'groups', scope: SCOPES.GROUPS_READ, transport: true }),
  'collaboration.list': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'collaboration.permissions': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'collaboration.info': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'collaboration.read': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'collaboration.download': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'knowledge.roots': Object.freeze({ domain: 'knowledge', scope: SCOPES.KNOWLEDGE_READ, transport: false }),
  'knowledge.search': Object.freeze({ domain: 'knowledge', scope: SCOPES.KNOWLEDGE_READ, transport: true }),
  'knowledge.read': Object.freeze({ domain: 'knowledge', scope: SCOPES.KNOWLEDGE_READ, transport: true }),
  'wps.readWord': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'wps.listExcelSheets': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'wps.readExcel': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'wps.waitForPersistence': Object.freeze({ domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, transport: true }),
  'artifacts.renew': Object.freeze({ domain: 'drive', scope: SCOPES.ARTIFACTS_LEASE, transport: false }),
  'artifacts.release': Object.freeze({ domain: 'drive', scope: SCOPES.ARTIFACTS_LEASE, transport: false }),
});

const NOT_IMPLEMENTED_OPERATIONS = Object.freeze({
  collaboration: Object.freeze([
    'share', 'revokeShare', 'deliverShare',
  ]),
  wps: Object.freeze([
    'appendWord', 'writeExcelCell', 'save',
  ]),
});

const MAX_PAGE_SIZE = 50;
const DEFAULT_LEASE_MS = 15 * 60_000;
const MAX_LEASE_LIFETIME_MS = 60 * 60_000;
const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024;
const DEFAULT_DOWNLOAD_BYTES = 50 * 1024 * 1024;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(value, field = 'input') {
  if (!isObject(value)) throw new CloudError('INVALID_ARGUMENT', `${field} must be an object.`);
  return value;
}

function identifier(value, field) {
  const normalized = Number.isSafeInteger(value) ? String(value)
    : typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized.length > 512 || /[\s\u0000-\u001f\u007f]/u.test(normalized)
    || normalized.includes('*') || /\b[a-z][a-z\d+.-]*:\/\/|\/\/|^(?:[a-z]:[\\/]|\\\\|\/)/iu.test(normalized)
    || /\b(?:bearer\s+|token=|signature=)/iu.test(normalized)) {
    throw new CloudError('INVALID_ARGUMENT', `${field} must be a structured, URL-free identifier.`);
  }
  return normalized;
}

function groupIdentifier(value) {
  const input = identifier(value, 'groupId');
  return identifier(input.startsWith('g') ? input.slice(1) : input, 'groupId');
}

/**
 * Free text for a directory search.
 *
 * A person's name legitimately contains spaces, so this deliberately does not reuse
 * the whitespace-free `identifier()`; it still refuses control characters, an
 * over-long value and anything that looks like a URL or a credential.
 */
function searchText(value, field) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized || normalized.length > 200 || /[\u0000-\u001f\u007f]/u.test(normalized)
    || /\b[a-z][a-z\d+.-]*:\/\/|\b(?:bearer\s+|token=|signature=)/iu.test(normalized)) {
    throw new CloudError('INVALID_ARGUMENT', `${field} must be a non-empty single-line search text.`);
  }
  return normalized;
}

function driveRoot(value) {
  if (value?.kind === 'drive-root') return normalizeCloudResource(value, { code: 'INVALID_ARGUMENT' });
  return normalizeCloudResource({
    kind: 'drive-root',
    parentId: value?.parentId ?? -2,
    recursive: value?.recursive === true,
  }, { code: 'INVALID_ARGUMENT' });
}

function groupRoot(input) {
  return normalizeCloudResource({
    kind: 'group-space',
    groupId: groupIdentifier(input.groupId ?? input.resource?.groupId ?? input.reference?.groupId ?? input.reference?.resource?.groupId),
    dirId: input.dirId ?? input.resource?.dirId ?? input.reference?.dirId ?? input.reference?.resource?.dirId ?? 0,
  }, { code: 'INVALID_ARGUMENT' });
}

function wpsRoot(input) {
  return normalizeCloudResource({
    kind: 'drive-root',
    parentId: identifier(input.appFileId, 'appFileId'),
    recursive: false,
  }, { code: 'INVALID_ARGUMENT' });
}

function safeFileName(value) {
  const cleaned = Array.from(String(value ?? 'artifact.bin'), (character) => (
    character.charCodeAt(0) < 32 || /[\\/:*?"<>|]/u.test(character) ? '_' : character
  )).join('').slice(0, 120);
  return cleaned || 'artifact.bin';
}

function revisionHash(value) {
  return createContentHash({
    algorithm: 'sha256',
    value: createHash('sha256').update(String(value)).digest('hex'),
  });
}

function jsonForHash(value) {
  try { return JSON.stringify(value ?? null); } catch { return 'null'; }
}

function resourceId(resource) {
  if (resource.kind === 'drive-root') return `drive-root:${resource.parentId}:${resource.recursive}`;
  if (resource.kind === 'group-space') return `group-space:${resource.groupId}:${resource.dirId}`;
  if (resource.kind === 'conversation') return `conversation:${resource.conversationId}`;
  return `delivery-target:${resource.targetId}`;
}

/** Map a transport item to the fields a consumer may see. */
function publicDriveItem(item) {
  return {
    appFileId: item.appFileId ?? null,
    fileId: item.fileId ?? null,
    parentId: item.parentId ?? null,
    fileName: item.fileName ?? item.name ?? null,
    fileType: item.fileType ?? null,
    diskType: item.diskType ?? null,
    fileSize: item.fileSize ?? null,
    fileMd5: item.fileMd5 ?? null,
    rootUsn: item.rootUsn ?? null,
    version: item.version ?? null,
    updatedAt: item.updatedAt ?? null,
  };
}

function publicGroupItem(item) {
  return {
    id: item.id ?? item.fileId ?? null,
    fileName: item.name ?? item.fileName ?? null,
    type: item.type ?? null,
    fileSize: item.fileSize ?? null,
    fileMd5: item.fileMd5 ?? null,
    updatedAt: item.updatedAt ?? null,
    groupId: item.groupId ?? null,
    dirId: item.dirId ?? null,
  };
}

function pageNumber(value, field, fallback) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CloudError('INVALID_ARGUMENT', `${field} must be a positive integer.`);
  }
  return value;
}

function coverageForPage(page) {
  return createCoverage({
    complete: page.complete === true,
    ...(page.nextPage === null || page.nextPage === undefined ? {} : { nextCursor: String(page.nextPage) }),
    scannedCount: Array.isArray(page.items) ? page.items.length : undefined,
  });
}

/** Keep the stable error code; only fill in the request id when missing. */
function toCloudError(error, requestId) {
  if (isCloudError(error) || isVendorCloudError(error)) {
    if (!requestId || error.requestId) return error;
    return new CloudError(error.code, error.message, {
      requestId,
      auditId: error.auditId,
      providerCode: error.providerCode,
      retryAfterMs: error.retryAfterMs,
      candidates: error.candidates,
      coverage: error.coverage,
      reason: error.reason,
    });
  }
  const code = error?.code;
  if (['RATE_LIMITED', 'TOO_LARGE', 'AMBIGUOUS_NAME', 'RESOURCE_NOT_FOUND', 'REVISION_CHANGED',
    'OUTCOME_UNKNOWN', 'UNSAFE_URL', 'AUTH_REQUIRED', 'SCOPE_NOT_GRANTED', 'ACCOUNT_MISMATCH',
    'CAPABILITY_UNAVAILABLE', 'TARGET_NOT_FOUND', 'TARGET_AMBIGUOUS', 'STALE_RESOURCE'].includes(code)) {
    return new CloudError(code, error?.message ?? 'The cloud operation failed.', { requestId });
  }
  if (['INVALID_GRANT', 'INVALID_REQUEST', 'INVALID_CONFIG', 'INVALID_ARGUMENT',
    'DOWNLOAD_DESTINATION_FORBIDDEN', 'DOWNLOAD_DESTINATION_EXISTS'].includes(code)) {
    return new CloudError('INVALID_ARGUMENT', 'The cloud call arguments are invalid.', { requestId });
  }
  if (['DOWNLOAD_TOO_LARGE', 'QUOTA_EXCEEDED', 'SCAN_TIMEOUT'].includes(code)) {
    return new CloudError('TOO_LARGE', 'The cloud operation exceeded its bounded quota.', { requestId });
  }
  if (['DOWNLOAD_HTTPS_REQUIRED', 'DOWNLOAD_USERINFO_FORBIDDEN', 'DOWNLOAD_HOST_FORBIDDEN',
    'DOWNLOAD_REDIRECT_LIMIT'].includes(code)) {
    return new CloudError('UNSAFE_URL', 'The download URL or redirect was rejected by the safety policy.', { requestId });
  }
  if (['DOWNLOAD_HASH_MISMATCH', 'DOWNLOAD_SIZE_MISMATCH', 'DOWNLOAD_CONTENT_TYPE'].includes(code)) {
    return new CloudError('REVISION_CHANGED', 'The downloaded bytes did not match the expected resource revision.', { requestId });
  }
  // Unknown upstream failures are normalised: a raw provider message could carry a
  // URL or an id into a UI (`audit/cloud.md` §8.3 R7).
  return new CloudError('UPSTREAM_REJECTED', 'The cloud provider rejected the operation.', { requestId });
}

function notImplemented(operation) {
  return new CloudError('ecpan-cloud-capability-not-implemented',
    `${operation} is not implemented by @tigaly/dsh-ecpan-cloud.`,
    { reason: 'not-implemented' });
}

/** The immutable façade of one cloud service instance. */
export class EcpanCloudService {
  constructor({
    connection,
    configStore,
    grantStore,
    auditLog,
    transport,
    ready = Promise.resolve(),
    now = Date.now,
    logger = null,
    readLimiter,
    verifyIdentity = true,
    env,
  } = {}) {
    if (!connection || typeof connection.resolve !== 'function') {
      throw new TypeError('EcpanCloudService requires a connection layer');
    }
    if (!configStore || !grantStore || !auditLog) {
      throw new TypeError('EcpanCloudService requires config, Grant and audit stores');
    }
    this.connection = connection;
    this.configStore = configStore;
    this.grantStore = grantStore;
    this.auditLog = auditLog;
    this.transport = transport ?? new TransportRegistry(() => null);
    this.ready = Promise.resolve(ready);
    this.ready.catch(() => undefined);
    this.now = now;
    this.logger = logger;
    this.verifyIdentity = verifyIdentity !== false;
    this.readLimiter = readLimiter ?? new RateLimiter({ limit: 60, intervalMs: 60_000, now });
    this.leases = new Map();
    this.env = env ?? process.env;
    this.closed = false;
  }

  // ------------------------------------------------------------------- meta

  describe() {
    return Object.freeze({
      name: 'ecpanCloud',
      contractVersion: CONTRACT_VERSION,
      connectionOwner: 'ctx.ecpanClient',
      call: Object.freeze({
        required: Object.freeze(['auth.callerId', 'requestId', 'reason', 'providerId']),
        service: Object.freeze(['auth.kind=service', 'auth.grantId']),
        imTurn: Object.freeze(['not served: the IM Turn proof stays in the IM host']),
        writes: Object.freeze(['not implemented in this release']),
      }),
      domains: Object.freeze({
        contacts: Object.freeze(['search', 'get']),
        drive: Object.freeze(['list', 'info', 'parents', 'capacity', 'read', 'download']),
        groups: Object.freeze(['list', 'listFiles', 'listDirectories', 'path', 'getPath', 'getFile', 'read', 'download']),
        knowledge: Object.freeze(['roots', 'search', 'read']),
        collaboration: Object.freeze(['list', 'permissions', 'info', 'read', 'download']),
        artifacts: Object.freeze(['renew', 'release']),
        wps: Object.freeze(['readWord', 'listExcelSheets', 'readExcel', 'waitForPersistence']),
      }),
      readOnlyCloudContent: true,
      writeDomains: Object.freeze([]),
      forbidden: Object.freeze(['upload', 'delete', 'signed URLs', 'tokens', 'WPS writes', 'share', 'deliver']),
      accountEpoch: Object.freeze({
        persisted: 'accountEpoch + epochAccountId',
        monotonic: 'global',
        grantBound: 'cloudSubject + accountEpoch',
        connectionFreshness: 'connectionGeneration (in memory, never in a Grant or the audit log)',
      }),
    });
  }

  async capabilities(call) {
    const normalized = createCallContext(call);
    return Object.freeze({
      contractVersion: CONTRACT_VERSION,
      callerId: normalized.auth.callerId,
      ...this.describe(),
    });
  }

  /** The three lists the migration report must be able to quote. */
  capabilityReport() {
    const implemented = Object.entries(IMPLEMENTED_OPERATIONS).map(([operation, contract]) => Object.freeze({
      operation,
      domain: contract.domain,
      scope: contract.scope,
      requiresTransport: contract.transport,
      availableNow: contract.transport ? this.transport.available : this.connection.available,
    }));
    const unavailable = implemented
      .filter((row) => !row.availableNow)
      .map((row) => Object.freeze({
        operation: row.operation,
        code: row.requiresTransport ? 'ecpan-cloud-transport-unavailable' : 'ecpan-cloud-unavailable',
        reason: row.requiresTransport ? 'no-transport-provider' : (this.connection.unavailabilityReason ?? 'ecpan-client-absent'),
      }));
    const notImplemented = Object.entries(NOT_IMPLEMENTED_OPERATIONS).flatMap(([domain, methods]) => methods
      .map((method) => Object.freeze({
        operation: `${domain}.${method}`,
        code: 'ecpan-cloud-capability-not-implemented',
      })));
    return Object.freeze({
      connection: Object.freeze({
        available: this.connection.available,
        reason: this.connection.unavailabilityReason,
      }),
      transport: Object.freeze({ available: this.transport.available }),
      implemented: Object.freeze(implemented),
      unavailable: Object.freeze(unavailable),
      notImplemented: Object.freeze(notImplemented),
    });
  }

  /** Live status for a host or a settings page. Never connects anything. */
  status() {
    const clientStatus = this.connection.port?.status?.() ?? { count: 0, ready: 0, bots: [] };
    return Object.freeze({
      contractVersion: CONTRACT_VERSION,
      available: this.connection.available && !this.closed,
      reason: this.closed ? 'service-closed' : this.connection.unavailabilityReason,
      connection: Object.freeze({
        count: clientStatus.count ?? 0,
        ready: clientStatus.ready ?? 0,
        bots: Object.freeze((clientStatus.bots ?? []).map((bot) => Object.freeze({
          providerId: String(bot.botId),
          ready: bot.ready === true,
          connectionState: bot.connectionState ?? null,
        }))),
      }),
      transport: Object.freeze({ available: this.transport.available }),
      accountEpoch: this.connection.epochStore?.snapshot?.() ?? null,
      stores: Object.freeze({
        grants: this.grantStore.path,
        audit: this.auditLog.path,
        config: this.configStore.path,
      }),
    });
  }

  /** The single connected account, resolved without a call context. */
  async account({ providerId } = {}) {
    const handle = await this.#handle({ providerId });
    return Object.freeze({
      providerId: handle.providerId,
      botId: handle.botId,
      cloudSubject: handle.cloudSubject,
      displayName: handle.displayName,
      accountEpoch: handle.accountEpoch,
      connectionGeneration: handle.connectionGeneration,
      ready: handle.status?.ready === true,
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const leases = [...this.leases.values()];
    this.leases.clear();
    await this.ready.catch(() => undefined);
    await Promise.allSettled([
      ...leases.map((lease) => rm(lease.artifact.path, { force: true })),
      this.configStore.close(),
      this.grantStore.close(),
      this.auditLog.close(),
    ]);
  }

  // -------------------------------------------------------------- plumbing

  async #handle({ providerId }) {
    if (this.closed) {
      throw new CloudError('ecpan-cloud-unavailable', 'The ecpanCloud service is closed.', { reason: 'service-closed' });
    }
    return this.connection.resolve({ providerId });
  }

  #resolveProviderId(input) {
    const explicit = input.providerId ?? input.botId;
    // The identity axis is required (baseline B3): an implicit provider would
    // evaluate the Grant against an account the caller never named.
    return identifier(explicit, 'providerId');
  }

  async #record(input) {
    return this.auditLog.record({ ...input, timestamp: new Date(this.now()).toISOString() });
  }

  async #recordCompletion(input) {
    try {
      return await this.#record(input);
    } catch (error) {
      this.logger?.warn?.('[ecpan-cloud] could not append a redacted audit completion', error?.code);
      return null;
    }
  }

  #auditBase({ request, handle, action, resource, grant, actor, resourceIdOverride }) {
    return {
      requestId: request.requestId,
      callerId: request.auth.callerId,
      grantId: grant?.grantId,
      revision: grant?.revision,
      providerId: handle.providerId,
      cloudSubject: handle.cloudSubject,
      accountEpoch: handle.accountEpoch,
      action,
      resourceId: resourceIdOverride ?? resourceId(resource),
      sessionId: request.sessionId,
      actorId: actor ?? undefined,
    };
  }

  async #execute({ action, domain, scope, call, input, resourceFor, operation, auditResourceId }) {
    const startedAt = this.now();
    let request;
    let handle;
    let resource;
    let grant;
    let actor;
    let before;
    try {
      request = createCallContext(call);
      if (request.auth.kind !== 'service') {
        // The IM Turn proof needs the IM host's state stores. An account-layer
        // plugin cannot verify it, so it refuses instead of downgrading to the
        // looser Service rules (audit §5.3).
        throw new CloudError('ecpan-cloud-capability-not-implemented',
          'The IM Turn authorization track is not served by this plugin.', { reason: 'im-turn-proof-bridge-missing' });
      }
      requireObject(input);
      const providerId = this.#resolveProviderId(input);
      await this.ready;
      handle = await this.#handle({ providerId });
      resource = normalizeCloudResource(resourceFor(input, handle), { code: 'INVALID_ARGUMENT' });

      const space = resource.kind === 'group-space' ? 'group' : 'personal';
      if (space === 'personal') {
        actor = identifier(input.actor, 'actor');
      } else if (input.actor !== undefined) {
        actor = identifier(input.actor, 'actor');
      }
      const decision = evaluateCloudAccess(this.configStore.get(providerId), {
        domain,
        callKind: 'service',
        space,
        resource,
        actor: space === 'personal' ? actor : undefined,
        cloudSubject: handle.cloudSubject,
      });
      if (!decision.allowed) {
        throw new CloudError(decision.code, `Cloud access was denied: ${decision.code}.`,
          decision.reason ? { reason: decision.reason } : undefined);
      }

      grant = this.grantStore.getGrant(request.auth.grantId);
      if (!grant) throw new CloudError('GRANT_NOT_FOUND', 'A current Service Grant is required.');
      this.grantStore.authorize(request.auth.grantId, {
        callerId: request.auth.callerId,
        providerId,
        cloudSubject: handle.cloudSubject,
        accountEpoch: handle.accountEpoch,
        revision: grant.revision,
        action: scope,
        resource,
      });
      this.readLimiter.assertAllowed(request.auth.callerId);

      const base = this.#auditBase({ request, handle, action, resource, grant, actor, resourceIdOverride: auditResourceId });
      before = await this.#record({ ...base, decision: 'allow', outcome: 'started', durationMs: 0 });

      const output = await Promise.resolve(operation({ request, input, handle, resource, grant, actor }));
      const completed = await this.#record({
        ...base,
        decision: 'allow',
        outcome: 'success',
        bytes: Number.isSafeInteger(output?.bytes) ? output.bytes : null,
        durationMs: Math.max(0, this.now() - startedAt),
      });
      return createCloudEnvelope({
        contractVersion: CONTRACT_VERSION,
        requestId: request.requestId,
        auditId: completed.auditId,
        providerId: handle.providerId,
        accountEpoch: handle.accountEpoch,
        observedAt: new Date(this.now()).toISOString(),
        data: output?.data === undefined ? null : output.data,
        coverage: output?.coverage ?? { complete: true },
      });
    } catch (error) {
      const cloudError = toCloudError(error, request?.requestId);
      if (request && handle && resource) {
        const completed = await this.#recordCompletion({
          ...this.#auditBase({ request, handle, action, resource, grant, actor, resourceIdOverride: auditResourceId }),
          decision: before ? 'allow' : 'deny',
          outcome: cloudError.code,
          providerCode: cloudError.providerCode,
          durationMs: Math.max(0, this.now() - startedAt),
        });
        if (completed && !cloudError.auditId) {
          throw new CloudError(cloudError.code, cloudError.message, {
            requestId: request.requestId,
            auditId: completed.auditId,
            providerCode: cloudError.providerCode,
            retryAfterMs: cloudError.retryAfterMs,
            candidates: cloudError.candidates,
            coverage: cloudError.coverage,
            reason: cloudError.reason,
          });
        }
      }
      throw cloudError;
    }
  }

  // ----------------------------------------------------------------- domains

  async #assertDriveReferenceInRoot(handle, reference, root) {
    const parentId = reference.parentId ?? reference.resource?.parentId;
    if (String(parentId) === String(root.parentId)) return;
    if (String(root.parentId) === '-2' && root.recursive) return;
    if (!root.recursive) {
      throw new CloudError('SCOPE_NOT_GRANTED', 'The drive reference is outside its exact Grant root.');
    }
    const getParents = this.transport.fn('drive.parents');
    const parents = await getParents({
      providerId: handle.providerId,
      parentId,
      rootUsn: reference.rootUsn ?? reference.fileCreator,
      diskType: reference.diskType ?? 1,
    });
    if (!parents.some((entry) => String(entry.appFileId) === String(root.parentId))) {
      throw new CloudError('SCOPE_NOT_GRANTED', 'The drive reference is outside its recursive Grant root.');
    }
  }

  #downloadOptions(input, request, reference, handle) {
    const requested = input.download === undefined ? {} : requireObject(input.download, 'download');
    if (!Array.isArray(requested.allowedHosts) || requested.allowedHosts.length === 0) {
      throw new CloudError('INVALID_ARGUMENT', 'download.allowedHosts must be an exact, non-empty hostname whitelist.');
    }
    const maxBytes = requested.maxBytes ?? DEFAULT_DOWNLOAD_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_DOWNLOAD_BYTES) {
      throw new CloudError('TOO_LARGE', 'download.maxBytes exceeds the 120 MiB Service ceiling.');
    }
    const expectedHashes = { ...(requested.expectedHashes ?? {}) };
    if (/^[a-f\d]{32}$/iu.test(reference.fileMd5 ?? '')) {
      expectedHashes.md5 ??= reference.fileMd5.toLowerCase();
    }
    const tempRoot = resolveDownloadTempRoot(this.env);
    const destination = requested.destination ?? join(
      tempRoot,
      'dsh-ecpan',
      identifier(handle.providerId, 'providerId'),
      `${randomUUID()}-${safeFileName(reference.fileName ?? reference.name ?? reference.appFileId ?? reference.id)}`,
    );
    return {
      ...requested,
      tempRoot,
      destination,
      maxBytes,
      expectedHashes,
      signal: request.signal,
    };
  }

  async #registerDownloaded(downloaded, {
    handle, root, representation = 'file', parentPath = '', reference = {},
  }) {
    const metadata = downloaded?.metadata;
    const raw = downloaded?.artifact;
    if (!metadata || !raw || !Number.isSafeInteger(raw.sizeBytes) || !raw.hash?.sha256) {
      throw new CloudError('UPSTREAM_REJECTED', 'The adapter returned an incomplete safe download result.');
    }
    const tempRoot = resolveDownloadTempRoot(this.env);
    const localPath = typeof raw.path === 'string' ? relative(tempRoot, raw.path) : '..';
    if (!localPath || localPath === '..' || localPath.startsWith(`..${sep}`) || isAbsolute(localPath)) {
      throw new CloudError('UPSTREAM_REJECTED', 'The adapter returned an artifact outside the controlled download root.');
    }
    if (this.closed) {
      await rm(raw.path, { force: true }).catch(() => undefined);
      throw new CloudError('ecpan-cloud-unavailable', 'The cloud service closed before the artifact was leased.', {
        reason: 'service-closed',
      });
    }
    if (reference.fileMd5 && metadata.fileMd5 && reference.fileMd5 !== metadata.fileMd5) {
      await rm(raw.path, { force: true }).catch(() => undefined);
      throw new CloudError('REVISION_CHANGED', 'The resource revision changed before download.');
    }
    const retrievedAt = new Date(this.now()).toISOString();
    const expiresAt = new Date(this.now() + DEFAULT_LEASE_MS).toISOString();
    const hash = createContentHash({ algorithm: 'sha256', value: raw.hash.sha256 });
    const revision = createRevision({
      ...(metadata.version !== null && metadata.version !== undefined && String(metadata.version) !== '0'
        ? { providerVersion: String(metadata.version) } : {}),
      hash,
      representation,
    });
    const artifact = createArtifact({
      leaseId: `lease_${randomUUID()}`,
      path: raw.path,
      bytes: raw.sizeBytes,
      hash,
      source: metadata.resource,
      revision,
      retrievedAt,
      expiresAt,
    });
    const citation = createCitation({
      citationId: `citation_${randomUUID()}`,
      rootId: knowledgeRootId(root) ?? `root-${resourceId(root)}`,
      resource: metadata.resource,
      title: metadata.fileName ?? metadata.name,
      parentPath,
      revision,
      retrievedAt,
      artifact,
      coverage: { complete: true },
    });
    if (this.closed) {
      await rm(raw.path, { force: true }).catch(() => undefined);
      throw new CloudError('ecpan-cloud-unavailable', 'The cloud service closed before the artifact was leased.', {
        reason: 'service-closed',
      });
    }
    this.leases.set(artifact.leaseId, {
      artifact,
      citation,
      root,
      providerId: handle.providerId,
      cloudSubject: handle.cloudSubject,
      accountEpoch: handle.accountEpoch,
      createdAt: this.now(),
      maximumExpiresAt: this.now() + MAX_LEASE_LIFETIME_MS,
    });
    return {
      data: { metadata, artifact, citation },
      coverage: { complete: true },
      bytes: raw.sizeBytes,
    };
  }

  async #materialize(context, domain, reference, representation = 'file') {
    const { request, input, handle, resource } = context;
    let authorizedReference = reference;
    if (domain === 'groups') {
      const referenceGroup = groupIdentifier(reference.groupId ?? reference.resource?.groupId);
      const referenceDir = identifier(reference.dirId ?? reference.resource?.dirId ?? 0, 'dirId');
      if (resource.kind !== 'group-space' || referenceGroup !== resource.groupId || referenceDir !== resource.dirId) {
        throw new CloudError('SCOPE_NOT_GRANTED', 'The group download reference does not match the authorized group and directory.');
      }
      authorizedReference = { ...reference, groupId: resource.groupId, dirId: resource.dirId };
    } else {
      await this.#assertDriveReferenceInRoot(handle, reference, resource);
    }
    const options = this.#downloadOptions(input, request, authorizedReference, handle);
    const download = this.transport.fn(`${domain}.read`);
    const downloaded = await download({
      ...authorizedReference,
      providerId: handle.providerId,
    }, options);
    return this.#registerDownloaded(downloaded, {
      handle,
      root: resource,
      representation,
      parentPath: input.parentPath ?? '',
      reference,
    });
  }

  #wps(method) {
    return async (call, input) => this.#execute({
      action: `wps.${method}`,
      domain: 'collaboration',
      scope: SCOPES.COLLABORATION_READ,
      call,
      input,
      resourceFor: wpsRoot,
      operation: async ({ request, input: value, handle, resource }) => {
        if (method === 'waitForPersistence') {
          const referenceId = value.reference?.appFileId ?? value.reference?.resource?.id;
          if (!referenceId || identifier(referenceId, 'reference.appFileId') !== value.appFileId) {
            throw new CloudError('SCOPE_NOT_GRANTED', 'Persistence reconciliation must use the same appFileId as its document Grant.');
          }
        }
        const operationInput = { ...value, providerId: handle.providerId, signal: request.signal };
        if (method === 'waitForPersistence' && value.download !== undefined) {
          const reference = { ...(value.reference ?? {}) };
          if (value.expected?.fileMd5) reference.fileMd5 = value.expected.fileMd5;
          else delete reference.fileMd5;
          operationInput.download = this.#downloadOptions(value, request, reference, handle);
        }
        const operation = this.transport.fn(`wps.${method}`);
        const result = await operation(operationInput);
        const data = {
          ...result,
          resource: createResourceRef({ kind: 'drive-file', id: value.appFileId }),
        };
        if (method === 'readWord') {
          data.revision = createRevision({ hash: revisionHash(result.text), representation: 'editor-live' });
        } else if (method === 'readExcel') {
          data.revision = createRevision({ hash: revisionHash(jsonForHash(result.value)), representation: 'editor-live' });
        }
        if (method === 'waitForPersistence' && result.artifact) {
          const registered = await this.#registerDownloaded(
            { metadata: result.metadata, artifact: result.artifact },
            { handle, root: resource, representation: 'office-snapshot', reference: result.metadata ?? value.reference ?? {} },
          );
          data.artifact = registered.data.artifact;
          data.citation = registered.data.citation;
          return { data, coverage: { complete: true }, bytes: registered.bytes };
        }
        return { data, coverage: { complete: true } };
      },
    });
  }

  #leaseFor(input) {
    const lease = this.leases.get(input.leaseId);
    const providerId = input.providerId ?? input.botId;
    if (!lease || lease.providerId !== providerId) {
      throw new CloudError('RESOURCE_NOT_FOUND', 'The artifact lease does not exist.');
    }
    return lease;
  }

  #leaseRoot(lease, handle) {
    if (lease.cloudSubject !== handle.cloudSubject || lease.accountEpoch !== handle.accountEpoch) {
      throw new CloudError('STALE_RESOURCE', 'The artifact lease belongs to an earlier account epoch.');
    }
    return lease.root;
  }

  artifacts = Object.freeze({
    renew: async (call, input) => {
      requireObject(input);
      const lease = this.#leaseFor(input);
      const domain = lease.root.kind === 'group-space' ? 'groups' : 'drive';
      return this.#execute({
        action: 'artifacts.renew', domain, scope: SCOPES.ARTIFACTS_LEASE, call, input,
        resourceFor: (_value, handle) => this.#leaseRoot(lease, handle),
        operation: async () => {
          const current = this.#leaseFor(input);
          if (current.artifact.expiresAt <= new Date(this.now()).toISOString()) {
            throw new CloudError('STALE_RESOURCE', 'The artifact lease has expired.');
          }
          const ttlMs = input.ttlMs ?? DEFAULT_LEASE_MS;
          if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > DEFAULT_LEASE_MS) {
            throw new CloudError('INVALID_ARGUMENT', 'ttlMs must be between 1 and 15 minutes.');
          }
          const expiresAt = new Date(Math.min(this.now() + ttlMs, current.maximumExpiresAt)).toISOString();
          const artifact = createArtifact({ ...current.artifact, expiresAt });
          this.leases.set(input.leaseId, { ...current, artifact });
          return { data: { artifact }, coverage: { complete: true }, bytes: artifact.bytes };
        },
      });
    },
    release: async (call, input) => {
      requireObject(input);
      const lease = this.#leaseFor(input);
      const domain = lease.root.kind === 'group-space' ? 'groups' : 'drive';
      return this.#execute({
        action: 'artifacts.release', domain, scope: SCOPES.ARTIFACTS_LEASE, call, input,
        resourceFor: (_value, handle) => this.#leaseRoot(lease, handle),
        operation: async () => {
          const current = this.#leaseFor(input);
          this.leases.delete(input.leaseId);
          await rm(current.artifact.path, { force: true });
          return { data: { leaseId: input.leaseId, released: true }, coverage: { complete: true }, bytes: current.artifact.bytes };
        },
      });
    },
  });

  wps = Object.freeze({
    readWord: this.#wps('readWord'),
    listExcelSheets: this.#wps('listExcelSheets'),
    readExcel: this.#wps('readExcel'),
    waitForPersistence: this.#wps('waitForPersistence'),
  });

  drive = Object.freeze({
    list: async (call, input) => this.#execute({
      action: 'drive.list',
      domain: 'drive',
      scope: SCOPES.DRIVE_READ,
      call,
      input,
      resourceFor: (value) => driveRoot({
        parentId: value.parentId ?? value.root?.parentId ?? -2,
        recursive: value.includeSubdirectories === true,
      }),
      operation: async ({ input: value, resource, handle }) => {
        const list = this.transport.fn('drive.list');
        const page = pageNumber(value.page, 'page', 1);
        const pageSize = Math.min(MAX_PAGE_SIZE, pageNumber(value.pageSize, 'pageSize', 50));
        const result = await list({
          providerId: handle.providerId,
          parentId: resource.parentId,
          page,
          pageSize,
          ...(resource.recursive ? { includeSubdirectories: true } : {}),
          signal: value.signal,
        });
        const normalized = normalizeTransportPage(result, { group: 'drive', page, pageSize });
        return {
          data: {
            items: normalized.items.map(publicDriveItem),
            recordCount: Number.isSafeInteger(result?.recordCount) ? result.recordCount : null,
            page,
            pageSize,
          },
          coverage: coverageForPage(normalized),
        };
      },
    }),
    info: async (call, input) => this.#execute({
      action: 'drive.info', domain: 'drive', scope: SCOPES.DRIVE_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? {
        parentId: value.reference?.parentId ?? value.parentId,
        recursive: value.root?.recursive === true,
      }),
      operation: async ({ input: value, handle, resource }) => {
        const reference = value.reference ?? value;
        await this.#assertDriveReferenceInRoot(handle, reference, resource);
        const getFileInfo = this.transport.fn('drive.info');
        const metadata = await getFileInfo({ ...reference, providerId: handle.providerId });
        return {
          data: { ...publicDriveItem(metadata), resource: metadata.resource ?? null },
          coverage: { complete: true },
        };
      },
    }),
    parents: async (call, input) => this.#execute({
      action: 'drive.parents', domain: 'drive', scope: SCOPES.DRIVE_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? { parentId: value.parentId, recursive: false }),
      operation: async ({ input: value, handle }) => {
        const getParents = this.transport.fn('drive.parents');
        const result = await getParents({ ...value, providerId: handle.providerId });
        return { data: result, coverage: { complete: true } };
      },
    }),
    capacity: async (call, input) => this.#execute({
      action: 'drive.capacity', domain: 'drive', scope: SCOPES.DRIVE_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? { parentId: -2, recursive: false }),
      operation: async ({ handle }) => {
        const capacity = this.transport.fn('drive.capacity');
        return { data: await capacity({ providerId: handle.providerId }), coverage: { complete: true } };
      },
    }),
    read: async (call, input) => this.#execute({
      action: 'drive.read', domain: 'drive', scope: SCOPES.DRIVE_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? {
        parentId: value.reference?.parentId ?? value.parentId,
        recursive: value.root?.recursive === true,
      }),
      operation: async (context) => this.#materialize(context, 'drive', context.input.reference ?? context.input),
    }),
    download: async (call, input) => this.drive.read(call, input),
  });

  groups = Object.freeze({
    list: async (call, input) => this.#execute({
      action: 'groups.list',
      domain: 'groups',
      scope: SCOPES.GROUPS_READ,
      call,
      input,
      resourceFor: (value) => groupRoot(value),
      operation: async ({ input: value, resource, handle }) => {
        const list = this.transport.fn('groups.list');
        const result = await list({
          providerId: handle.providerId,
          groupId: resource.groupId,
          dirId: resource.dirId,
          signal: value.signal,
        });
        const normalized = normalizeTransportPage(result, { group: 'groups' });
        // A group listing has no completeness cursor: even a full local walk is
        // 'unknown' unless the transport can prove otherwise (G4).
        const complete = result?.complete === true ? true
          : result?.complete === 'unknown' || result?.complete === undefined ? 'unknown'
            : false;
        return {
          data: { items: normalized.items.map(publicGroupItem), groupId: resource.groupId, dirId: resource.dirId },
          coverage: createCoverage({ complete, scannedCount: normalized.items.length }),
        };
      },
    }),
    listFiles: async (call, input) => this.groups.list(call, input),
    listDirectories: async (call, input) => this.#execute({
      action: 'groups.listDirectories', domain: 'groups', scope: SCOPES.GROUPS_READ, call, input,
      resourceFor: groupRoot,
      operation: async ({ input: value, handle, resource }) => {
        const listDirectories = this.transport.fn('groups.listDirectories');
        const result = await listDirectories({
          providerId: handle.providerId,
          groupId: resource.groupId,
          dirId: resource.dirId,
          signal: value.signal,
        });
        const normalized = normalizeTransportPage(result, { group: 'groups' });
        return {
          data: { items: normalized.items.map(publicGroupItem), groupId: resource.groupId, dirId: resource.dirId },
          coverage: createCoverage(result.coverage ?? { complete: 'unknown', scannedCount: normalized.items.length }),
        };
      },
    }),
    path: async (call, input) => this.#execute({
      action: 'groups.path', domain: 'groups', scope: SCOPES.GROUPS_READ, call, input,
      resourceFor: groupRoot,
      operation: async ({ input: value, handle, resource }) => {
        const getPath = this.transport.fn('groups.path');
        const result = await getPath({
          providerId: handle.providerId,
          groupId: resource.groupId,
          dirId: resource.dirId,
          signal: value.signal,
        });
        return { data: result, coverage: { complete: 'unknown' } };
      },
    }),
    getPath: async (call, input) => this.groups.path(call, input),
    getFile: async (call, input) => this.#execute({
      action: 'groups.getFile', domain: 'groups', scope: SCOPES.GROUPS_READ, call, input,
      resourceFor: groupRoot,
      operation: async ({ input: value, handle, resource }) => {
        const getFile = this.transport.fn('groups.getFile');
        const result = await getFile({
          ...value,
          providerId: handle.providerId,
          groupId: resource.groupId,
          dirId: resource.dirId,
        });
        return { data: { ...publicGroupItem(result), resource: result.resource ?? null }, coverage: { complete: true } };
      },
    }),
    read: async (call, input) => this.#execute({
      action: 'groups.read', domain: 'groups', scope: SCOPES.GROUPS_READ, call, input,
      resourceFor: groupRoot,
      operation: async (context) => this.#materialize(context, 'groups', context.input.reference ?? context.input),
    }),
    download: async (call, input) => this.groups.read(call, input),
  });

  collaboration = Object.freeze({
    list: async (call, input) => this.#execute({
      action: 'collaboration.list', domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? { parentId: -2, recursive: true }),
      operation: async ({ input: value, handle }) => {
        const list = this.transport.fn('collaboration.list');
        const page = pageNumber(value.page, 'page', 1);
        const pageSize = Math.min(MAX_PAGE_SIZE, pageNumber(value.pageSize, 'pageSize', 20));
        const result = await list({
          providerId: handle.providerId,
          source: value.source ?? 'own',
          page,
          pageSize,
        });
        const normalized = normalizeTransportPage(result, { group: 'collaboration', page, pageSize });
        return {
          data: { ...result, items: normalized.items, live: false, representation: 'office-snapshot' },
          coverage: coverageForPage(normalized),
        };
      },
    }),
    permissions: async (call, input) => this.#execute({
      action: 'collaboration.permissions', domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? {
        parentId: value.reference?.parentId ?? value.parentId,
        recursive: value.root?.recursive === true,
      }),
      operation: async ({ input: value, handle, resource }) => {
        const reference = value.reference ?? value;
        await this.#assertDriveReferenceInRoot(handle, reference, resource);
        const getPermissions = this.transport.fn('collaboration.permissions');
        return {
          data: await getPermissions({ ...reference, providerId: handle.providerId }),
          coverage: { complete: true },
        };
      },
    }),
    info: async (call, input) => this.#execute({
      action: 'collaboration.info', domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? {
        parentId: value.reference?.parentId ?? value.parentId,
        recursive: value.root?.recursive === true,
      }),
      operation: async ({ input: value, handle, resource }) => {
        const reference = value.reference ?? value;
        await this.#assertDriveReferenceInRoot(handle, reference, resource);
        const getFileInfo = this.transport.fn('collaboration.info');
        const metadata = await getFileInfo({ ...reference, providerId: handle.providerId });
        return {
          data: { ...publicDriveItem(metadata), resource: metadata.resource ?? null, live: false },
          coverage: { complete: true },
        };
      },
    }),
    read: async (call, input) => this.#execute({
      action: 'collaboration.read', domain: 'collaboration', scope: SCOPES.COLLABORATION_READ, call, input,
      resourceFor: (value) => driveRoot(value.root ?? {
        parentId: value.reference?.parentId ?? value.parentId,
        recursive: value.root?.recursive === true,
      }),
      operation: async (context) => this.#materialize(
        context, 'collaboration', context.input.reference ?? context.input, 'office-snapshot',
      ),
    }),
    download: async (call, input) => this.collaboration.read(call, input),
  });

  contacts = Object.freeze({
    search: async (call, input) => this.#execute({
      action: 'contacts.search',
      domain: 'collaboration',
      scope: SCOPES.CONTACTS_READ,
      call,
      input,
      resourceFor: (value) => normalizeCloudResource({
        kind: 'conversation',
        conversationId: value.conversationId ?? 'ecpan-directory',
      }, { code: 'INVALID_ARGUMENT' }),
      operation: async ({ request, input: value, handle }) => {
        const channel = handle.channel;
        if (!channel || typeof channel.searchUsers !== 'function') {
          throw new CloudError('ecpan-cloud-transport-unavailable',
            'The shared Ecpan channel does not expose searchUsers.', { reason: 'channel-method-missing' });
        }
        const keyword = searchText(value.keyword, 'keyword');
        const result = await channel.searchUsers(keyword, { signal: request.signal });
        if (!result || typeof result !== 'object' || Array.isArray(result)
          || !Array.isArray(result.users) || typeof result.hasMore !== 'boolean') {
          throw new CloudError('UPSTREAM_REJECTED', 'The Ecpan channel returned an invalid contact search result.',
            { reason: 'invalid-directory-response' });
        }
        const items = result.users.map((user) => ({
          uid: user?.userId ?? null,
          userId: user?.userId ?? null,
          name: user?.name ?? null,
          // The directory's mobile number is masked even for an authorized caller:
          // no cloud read needs the full number (baseline `maskMobile`).
          mobile: maskMobile(user?.mobile),
          deptName: user?.deptName ?? null,
          deptAllPath: user?.deptAllPath ?? null,
          title: user?.title ?? null,
        }));
        return {
          data: { items },
          coverage: createCoverage({
            complete: result.hasMore !== true,
            scannedCount: items.length,
          }),
        };
      },
    }),
    get: async (call, input) => this.#execute({
      action: 'contacts.get',
      domain: 'collaboration',
      scope: SCOPES.CONTACTS_READ,
      call,
      input,
      resourceFor: (value) => normalizeCloudResource({
        kind: 'conversation',
        conversationId: value.conversationId ?? 'ecpan-directory',
      }, { code: 'INVALID_ARGUMENT' }),
      operation: async ({ request, input: value, handle }) => {
        const channel = handle.channel;
        if (!channel || typeof channel.userInfo !== 'function') {
          throw new CloudError('ecpan-cloud-transport-unavailable',
            'The shared Ecpan channel does not expose userInfo.', { reason: 'channel-method-missing' });
        }
        const uid = identifier(value.uid ?? value.userId, 'uid');
        const profile = await channel.userInfo(uid, { signal: request.signal });
        if (!profile) throw new CloudError('RESOURCE_NOT_FOUND', 'The contact was not found.');
        return {
          data: { uid, userId: uid, name: profile?.name ?? null, mobile: maskMobile(profile?.mobile) },
          coverage: { complete: true },
        };
      },
    }),
  });

  // --------------------------------------------------------------- knowledge

  #selectKnowledgeRoots(call, input) {
    const request = createCallContext(call);
    if (request.auth.kind !== 'service') {
      throw new CloudError('ecpan-cloud-capability-not-implemented',
        'Knowledge roots are explicit Service Grant registrations.', { reason: 'im-turn-proof-bridge-missing' });
    }
    const grant = this.grantStore.getGrant(request.auth.grantId);
    if (!grant) throw new CloudError('GRANT_NOT_FOUND', 'A current Service Grant is required.');
    const available = knowledgeRootsFromGrant(grant);
    const requested = input.rootIds ?? (input.rootId ? [input.rootId] : available.map((root) => root.rootId));
    if (!Array.isArray(requested) || requested.length === 0 || requested.length > KNOWLEDGE_LIMITS.maxRoots) {
      throw new CloudError('INVALID_ARGUMENT',
        `Select between 1 and ${KNOWLEDGE_LIMITS.maxRoots} knowledge roots.`);
    }
    const selected = requested.map((value) => {
      const rootId = identifier(value, 'rootId');
      const root = available.find((candidate) => candidate.rootId === rootId);
      if (!root) {
        throw new CloudError('SCOPE_NOT_GRANTED', 'The requested knowledge root is not registered on this Grant.');
      }
      return root;
    });
    if (new Set(selected.map((root) => root.rootId)).size !== selected.length) {
      throw new CloudError('INVALID_ARGUMENT', 'Knowledge rootIds must not contain duplicates.');
    }
    return { request, grant, roots: selected };
  }

  #combineKnowledge(envelopes, failures = []) {
    if (envelopes.length === 0) {
      throw new CloudError('UPSTREAM_REJECTED', 'No knowledge root returned a readable result.');
    }
    const items = envelopes.flatMap((envelope) => envelope.data?.items ?? []);
    const scannedCount = envelopes.reduce((sum, envelope) => sum + (envelope.coverage.scannedCount ?? 0), 0);
    const complete = failures.length > 0 || envelopes.some((envelope) => envelope.coverage.complete === false)
      ? false
      : envelopes.some((envelope) => envelope.coverage.complete === 'unknown') ? 'unknown' : true;
    const last = envelopes.at(-1);
    return createCloudEnvelope({
      contractVersion: CONTRACT_VERSION,
      requestId: last.requestId,
      auditId: last.auditId,
      providerId: last.providerId,
      accountEpoch: last.accountEpoch,
      observedAt: last.observedAt,
      data: {
        items,
        roots: envelopes.map((envelope) => ({
          rootId: envelope.data?.rootId ?? null,
          complete: envelope.coverage.complete,
        })),
      },
      coverage: createCoverage({
        complete,
        scannedCount,
        ...(failures.length ? { failures } : {}),
      }),
    });
  }

  knowledge = Object.freeze({
    roots: async (call, input) => {
      requireObject(input);
      const { roots } = this.#selectKnowledgeRoots(call, input);
      const envelopes = [];
      for (const root of roots) {
        envelopes.push(await this.#execute({
          action: 'knowledge.roots',
          domain: 'knowledge',
          scope: SCOPES.KNOWLEDGE_READ,
          call,
          input: { ...input },
          resourceFor: () => root.resource,
          operation: async () => ({
            data: { rootId: root.rootId, items: [{ rootId: root.rootId, resource: root.resource }] },
            coverage: { complete: true },
          }),
        }));
      }
      return this.#combineKnowledge(envelopes);
    },
    search: async (call, input) => {
      requireObject(input);
      const { roots } = this.#selectKnowledgeRoots(call, input);
      const exactName = input.name ?? input.exactName;
      const query = input.query ?? '';
      if ((exactName !== undefined && (typeof exactName !== 'string' || !exactName))
        || (exactName === undefined && (typeof query !== 'string' || !query.trim()))) {
        throw new CloudError('INVALID_ARGUMENT', 'knowledge.search requires query or an exact name.');
      }
      const maxDepth = input.maxDepth ?? KNOWLEDGE_LIMITS.maxDepth;
      const maxItemsPerRoot = input.maxItemsPerRoot ?? KNOWLEDGE_LIMITS.maxItemsPerRoot;
      if (!Number.isSafeInteger(maxDepth) || maxDepth < 0 || maxDepth > KNOWLEDGE_LIMITS.maxDepth
        || !Number.isSafeInteger(maxItemsPerRoot) || maxItemsPerRoot < 1
        || maxItemsPerRoot > KNOWLEDGE_LIMITS.maxItemsPerRoot) {
        throw new CloudError('INVALID_ARGUMENT', 'Knowledge scan bounds exceed the service ceilings.');
      }
      const driveListOperation = this.transport.fn('drive.list');
      const groupsListOperation = this.transport.fn('groups.list');
      const providerId = input.providerId ?? input.botId;
      const driveList = (options) => driveListOperation({ ...options, providerId });
      const groupsList = (options) => groupsListOperation({ ...options, providerId });
      const budget = new ScanBudget({ maxItems: KNOWLEDGE_LIMITS.maxItems, now: this.now });
      const envelopes = [];
      const failures = [];
      let firstError;
      for (const root of roots) {
        try {
          envelopes.push(await this.#execute({
            action: 'knowledge.search',
            domain: 'knowledge',
            scope: SCOPES.KNOWLEDGE_READ,
            call,
            input: { ...input },
            resourceFor: () => root.resource,
            operation: async ({ request }) => {
              const scanned = await scanKnowledgeRoot({
                root,
                driveList,
                groupsList,
                query: exactName === undefined ? query : '',
                exactName,
                maxDepth,
                maxItemsPerRoot,
                budget,
                now: this.now,
                signal: request.signal,
              });
              return {
                data: { rootId: root.rootId, items: scanned.matches },
                coverage: scanned.coverage,
              };
            },
          }));
        } catch (error) {
          const cloudError = toCloudError(error, call?.requestId);
          const fatal = roots.length === 1 || ['AMBIGUOUS_NAME', 'SCOPE_NOT_GRANTED', 'AUTH_REQUIRED',
            'ACCOUNT_MISMATCH', 'INVALID_ARGUMENT', 'GRANT_ACCOUNT_CHANGED', 'GRANT_NOT_FOUND']
            .includes(cloudError.code);
          if (fatal) throw cloudError;
          firstError ??= cloudError;
          failures.push({ resource: createResourceRef({ kind: 'scan-root', id: root.rootId }), code: cloudError.code });
        }
      }
      if (envelopes.length === 0 && firstError) throw firstError;
      const combined = this.#combineKnowledge(envelopes, failures);
      if (exactName !== undefined && exactName !== null) {
        const unique = new Map(combined.data.items.map((item) => [`${item.rootId}:${item.appFileId ?? item.fileId}`, item]));
        if (unique.size > 1) {
          throw new CloudError('AMBIGUOUS_NAME', 'More than one knowledge root contains the exact name.', {
            candidates: [...unique.values()].map((item) => ({
              rootId: item.rootId,
              title: item.fileName,
              parentPath: item.parentPath,
              fileMd5: item.fileMd5,
            })),
          });
        }
      }
      return combined;
    },
    read: async (call, input) => {
      requireObject(input);
      const { roots: [root] } = this.#selectKnowledgeRoots(call, { ...input, rootIds: [input.rootId] });
      return this.#execute({
        action: 'knowledge.read', domain: 'knowledge', scope: SCOPES.KNOWLEDGE_READ, call, input,
        resourceFor: () => root.resource,
        operation: async (context) => {
          const resourceRef = createResourceRef(input.resource);
          let materialized;
          if (root.resource.kind === 'drive-root') {
            if (!String(resourceRef.kind).startsWith('drive-')) {
              throw new CloudError('RESOURCE_NOT_FOUND', 'The reference kind does not belong to this knowledge root.');
            }
            const reference = {
              appFileId: resourceRef.id,
              parentId: resourceRef.parentId ?? root.resource.parentId,
              rootUsn: input.rootUsn ?? input.fileCreator,
              fileType: input.fileType ?? 2,
              diskType: input.diskType ?? 1,
            };
            const readMetadata = this.transport.fn('drive.info');
            const metadata = await readMetadata({
              ...reference, providerId: context.handle.providerId,
            });
            if (metadata.appFileId !== resourceRef.id) {
              throw new CloudError('REVISION_CHANGED', 'The metadata returned a different file identifier.');
            }
            await this.#assertDriveReferenceInRoot(context.handle, metadata, root.resource);
            if (input.expected?.fileMd5 && metadata.fileMd5 !== input.expected.fileMd5) {
              throw new CloudError('REVISION_CHANGED', 'The knowledge resource hash changed after search.');
            }
            if (input.expected?.version !== undefined
              && String(metadata.version) !== String(input.expected.version)) {
              throw new CloudError('REVISION_CHANGED', 'The knowledge resource version changed after search.');
            }
            materialized = await this.#materialize(context, 'drive', metadata);
          } else {
            if (root.resource.kind !== 'group-space' || resourceRef.kind !== 'group-file') {
              throw new CloudError('RESOURCE_NOT_FOUND', 'The reference kind does not belong to this knowledge root.');
            }
            const getFile = this.transport.fn('groups.getFile');
            const metadata = await getFile({
              providerId: context.handle.providerId,
              groupId: root.resource.groupId,
              dirId: root.resource.dirId,
              fileId: resourceRef.id,
            });
            materialized = await this.#materialize(context, 'groups', {
              ...metadata,
              groupId: root.resource.groupId,
              dirId: root.resource.dirId,
            });
          }
          materialized.coverage = createCoverage({ complete: true, scannedCount: 1 });
          return materialized;
        },
      });
    },
  });

  // ------------------------------------------------- 管理面 (host-facing only)

  settings = Object.freeze({
    list: () => this.configStore.list(),
    get: (providerId) => this.configStore.get(providerId),
    set: async (providerId, value) => {
      // Configuration writes are administrative writes, not an offline edit of a
      // file. Resolve the live identity first so an account/provider mismatch can
      // never be hidden by a settings save. Offline Grant revocation remains the
      // deliberate exception and does not pass through this facade.
      const handle = await this.#handle({ providerId });
      return this.configStore.save(handle.providerId, value);
    },
  });

  grants = Object.freeze({
    list: () => this.grantStore.listGrants(),
    get: (grantId) => this.grantStore.getGrant(grantId),
    create: async (draft, { providerId } = {}) => {
      const handle = await this.#handle({ providerId });
      return this.grantStore.createGrant(draft, {
        providerId: handle.providerId,
        cloudSubject: handle.cloudSubject,
        accountEpoch: handle.accountEpoch,
      });
    },
    /**
     * Patch a Grant (whitelist enforced by the store).
     *
     * Enabling a Grant that belongs to another account epoch is refused here: the
     * legacy RPC refused it too (`cloud-rpc.mjs:334-337`, "旧代际只能停用"), and
     * failing at edit time is much easier to understand than a Grant that silently
     * never authorizes. Disabling is always allowed.
     */
    update: async (grantId, patch, options) => {
      const enabling = patch !== null && typeof patch === 'object' && patch.enabled === true;
      if (enabling) {
        const handle = await this.#handle({ providerId: options?.providerId });
        const current = this.grantStore.getGrant(grantId);
        if (current && current.cloudSubject !== null && current.accountEpoch !== handle.accountEpoch) {
          throw new CloudError('GRANT_ACCOUNT_CHANGED',
            'A Grant from an earlier account epoch can be disabled, but not enabled again.',
            { reason: 'legacy-epoch-cannot-be-enabled' });
        }
      }
      return this.grantStore.updateGrant(grantId, patch, options);
    },
    revoke: (grantId, options) => this.grantStore.revokeGrant(grantId, options),
    /**
     * The only path from a migrated Grant to an enabled one. It takes the subject
     * from the live connection, never from the caller, so it cannot be used to
     * "confirm" a Grant for an account that is not signed in.
     *
     * A legacy Grant issued under a different provider binding (the P4 cutover from
     * `ecpan_<hash>` to `bot-<hex>`) is only mapped when the caller asks for it, and
     * the mapping is written to the audit log so it is never an invisible rewrite.
     */
    confirm: async (grantId, { providerId, expectedRevision, allowProviderMapping = false } = {}) => {
      const handle = await this.#handle({ providerId });
      const before = this.grantStore.getGrant(grantId);
      const grant = await this.grantStore.confirmAccount(grantId, {
        providerId: handle.providerId,
        cloudSubject: handle.cloudSubject,
        accountEpoch: handle.accountEpoch,
      }, { expectedRevision, allowProviderMapping });
      const providerMapping = before && before.providerId !== grant.providerId
        ? Object.freeze({ from: before.providerId, to: grant.providerId })
        : null;
      // An idempotent repeat changes nothing: no write, so no audit line either.
      if (!before || before.revision !== grant.revision) {
        const basis = providerMapping
          ? `${NEEDS_ACCOUNT_CONFIRMATION}->active`
          : 'account-identity-unchanged';
        // The whitelist has no room for a free-form "before/after" pair, so the
        // structured combination string carries it — the same shape the legacy
        // collaboration audit used. `redactAuditResourceId` leaves these keys alone:
        // provider ids are structural, not quasi-sensitive.
        await this.#recordCompletion({
          requestId: randomUUID(),
          callerId: 'host:ecpan-cloud',
          grantId: grant.grantId,
          revision: grant.revision,
          providerId: grant.providerId,
          cloudSubject: grant.cloudSubject,
          accountEpoch: grant.accountEpoch,
          action: 'grants.confirm',
          resourceId: [
            `grant:${grant.grantId}`,
            `providerFrom=${providerMapping?.from ?? grant.providerId}`,
            `providerTo=${grant.providerId}`,
            `basis=${basis}`,
            'via=grants.confirm',
          ].join('|'),
          decision: 'allow',
          outcome: 'success',
          providerCode: providerMapping ? 'PROVIDER_MAPPED' : null,
          durationMs: 0,
        });
      }
      return Object.freeze({ grant, providerMapping });
    },
    migration: () => buildMigrationReport({ grantStore: this.grantStore, auditLog: this.auditLog, now: this.now }),
  });
}

/**
 * Refuse-and-name facades for everything this release does not implement.
 *
 * They are methods, not absent properties: `typeof service.wps.save === 'function'`
 * must be true so a capability probe reaches the explicit error instead of
 * concluding "wrong server". The error carries a stable code, so a caller can
 * distinguish "not implemented here" from "temporarily unavailable".
 */
function installNotImplemented(target, domain, methods) {
  for (const method of methods) {
    Object.defineProperty(target, method, {
      enumerable: true,
      configurable: false,
      writable: false,
      value: async () => { throw notImplemented(`${domain}.${method}`); },
    });
  }
  return Object.freeze(target);
}

function maskMobile(value) {
  if (typeof value !== 'string' || !value) return null;
  const digits = value.replace(/\s+/gu, '');
  if (digits.length < 7) return '***';
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

/** Build the service, with every unsupported operation refusing by name. */
export function createEcpanCloudService(options) {
  const service = new EcpanCloudService(options);
  const collaboration = installNotImplemented(
    { ...service.collaboration }, 'collaboration', NOT_IMPLEMENTED_OPERATIONS.collaboration,
  );
  const wps = installNotImplemented(
    { ...service.wps }, 'wps', NOT_IMPLEMENTED_OPERATIONS.wps,
  );
  return Object.freeze({
    contractVersion: CONTRACT_VERSION,
    describe: () => service.describe(),
    capabilities: (call) => service.capabilities(call),
    capabilityReport: () => service.capabilityReport(),
    status: () => service.status(),
    account: (options) => service.account(options ?? {}),
    close: () => service.close(),
    settings: service.settings,
    drive: service.drive,
    groups: service.groups,
    knowledge: service.knowledge,
    contacts: service.contacts,
    collaboration,
    wps,
    artifacts: service.artifacts,
    grants: service.grants,
    // Wiring details stay off the consumer-facing surface.
    _internals: Object.freeze({
      connection: service.connection,
      configStore: service.configStore,
      grantStore: service.grantStore,
      auditLog: service.auditLog,
      transport: service.transport,
      ready: service.ready,
    }),
  });
}
