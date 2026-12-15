import {
  CdpTargetPool,
  createEcpanCloudAdapter,
  portalCookieAccountResolver,
} from '../../vendor/ecpan-cloud/adapter/src/index.js';
import { CloudError } from '../contract/index.mjs';

export const DEFAULT_ECPAN_CDP_ORIGIN = 'http://127.0.0.1:9222';

function cleanId(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return '';
  return String(value).trim();
}

function providerIdFrom(input, options) {
  return input?.providerId ?? input?.botId ?? options?.providerId ?? options?.botId;
}

function publicInput(input) {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new CloudError('INVALID_ARGUMENT', 'Cloud transport input must be an object.');
  }
  const { providerId: _providerId, botId: _botId, ...output } = input;
  return output;
}

function transportUnavailable(message, reason) {
  return new CloudError('ecpan-cloud-transport-unavailable', message, { reason });
}

/**
 * Owns the cloud-only CDP pool and publishes the read-only cloud transport.
 *
 * The official connector remains the sole EcpanChannel/message-binding owner.
 * This class never constructs a channel, subscribes to messages, or closes the
 * shared client. Its pool is created lazily on the first operation and is closed
 * with the plugin. Every operation resolves the current connector handle first.
 */
export class EcpanCloudTransportProvider {
  #connection;
  #poolFactory;
  #adapterFactory;
  #portalAccountResolver;
  #cdp;
  #downloader;
  #logger;
  #records = new Map();
  #retiring = new Set();
  #closed = false;

  constructor({
    connection,
    poolFactory = (options) => new CdpTargetPool(options),
    adapterFactory = createEcpanCloudAdapter,
    portalAccountResolver = portalCookieAccountResolver,
    cdp = {},
    downloader,
    logger = null,
  } = {}) {
    if (!connection || typeof connection.resolve !== 'function') {
      throw new TypeError('EcpanCloudTransportProvider requires a live connection resolver.');
    }
    if (typeof poolFactory !== 'function' || typeof adapterFactory !== 'function'
      || typeof portalAccountResolver !== 'function') {
      throw new TypeError('Cloud transport factories and portal account resolver must be functions.');
    }
    this.#connection = connection;
    this.#poolFactory = poolFactory;
    this.#adapterFactory = adapterFactory;
    this.#portalAccountResolver = portalAccountResolver;
    this.#cdp = { origin: DEFAULT_ECPAN_CDP_ORIGIN, ...cdp };
    this.#downloader = downloader;
    this.#logger = logger;

    const invoke = (domain, method) => (input, options) => this.#invoke(domain, method, input, options);
    this.service = Object.freeze({
      drive: Object.freeze({
        list: invoke('drive', 'list'),
        getFileInfo: invoke('drive', 'getFileInfo'),
        getParents: invoke('drive', 'getParents'),
        capacity: invoke('drive', 'capacity'),
        downloadFile: invoke('drive', 'downloadFile'),
        read: invoke('drive', 'downloadFile'),
      }),
      groups: Object.freeze({
        list: invoke('groups', 'list'),
        listFiles: invoke('groups', 'list'),
        listDirectories: invoke('groups', 'listDirectories'),
        getPath: invoke('groups', 'getPath'),
        getFile: invoke('groups', 'getFile'),
        downloadFile: invoke('groups', 'downloadFile'),
        read: invoke('groups', 'downloadFile'),
      }),
      collaboration: Object.freeze({
        list: invoke('collaboration', 'list'),
        getPermissions: invoke('collaboration', 'getPermissions'),
        getFileInfo: invoke('collaboration', 'getFileInfo'),
        downloadFile: invoke('collaboration', 'downloadFile'),
        read: invoke('collaboration', 'downloadFile'),
      }),
      wps: Object.freeze({
        readWord: invoke('wps', 'readWord'),
        listExcelSheets: invoke('wps', 'listExcelSheets'),
        readExcel: invoke('wps', 'readExcel'),
        waitForPersistence: invoke('wps', 'waitForPersistence'),
      }),
      status: () => this.status(),
    });
  }

  status() {
    return Object.freeze({
      available: !this.#closed,
      closed: this.#closed,
      cachedAccounts: this.#records.size,
      connectionOwner: 'ctx.ecpanClient',
      cloudPoolOwner: '@tigaly/dsh-ecpan-cloud',
    });
  }

  async #closeRecord(record) {
    const errors = await Promise.allSettled([
      Promise.resolve().then(() => record.adapter?.close?.()),
      Promise.resolve().then(() => record.pool?.close?.()),
    ]);
    for (const result of errors) {
      if (result.status === 'rejected') {
        this.#logger?.warn?.('[ecpan-cloud] failed to close a cloud target pool', result.reason?.code ?? 'close-failed');
      }
    }
  }

  #retire(record) {
    if (!record) return;
    const retiring = this.#closeRecord(record).finally(() => this.#retiring.delete(retiring));
    this.#retiring.add(retiring);
  }

  #recordFor(handle) {
    if (this.#closed) {
      throw transportUnavailable('The cloud transport provider is closed.', 'transport-provider-closed');
    }
    const channel = handle.channel;
    if (!channel || typeof channel.readIdentity !== 'function') {
      throw transportUnavailable(
        'The official connector channel cannot re-read the signed-in identity.',
        'identity-check-unavailable',
      );
    }
    const previous = this.#records.get(handle.providerId);
    if (previous && previous.channel === channel && previous.cloudSubject === handle.cloudSubject
      && previous.connectionGeneration === handle.connectionGeneration) return previous;

    const cloudSubject = handle.cloudSubject;
    const accountResolver = async (target, evaluate) => {
      const [evidence, identity] = await Promise.all([
        this.#portalAccountResolver(target, evaluate),
        channel.readIdentity({}),
      ]);
      const evidenceId = cleanId(evidence?.accountId ?? evidence?.userId ?? evidence?.uid);
      if (!evidenceId || evidenceId !== cloudSubject || cleanId(identity?.userId ?? identity?.accountId) !== cloudSubject) {
        throw new CloudError('ACCOUNT_MISMATCH', 'The cloud target account does not match the official connector.', {
          reason: 'cloud-target-account-mismatch',
        });
      }
      return { accountId: cloudSubject };
    };
    const targetOptions = Object.fromEntries(['im', 'portal', 'wps'].map((kind) => [kind, {
      expectedAccount: cloudSubject,
      accountResolver,
    }]));

    let pool;
    let adapter;
    try {
      pool = this.#poolFactory({ ...this.#cdp });
      adapter = this.#adapterFactory({
        pool,
        targetOptions,
        ...(this.#downloader ? { downloader: this.#downloader } : {}),
      });
    } catch (error) {
      this.#retire({ pool, adapter });
      throw error;
    }
    if (!adapter || typeof adapter !== 'object') {
      this.#retire({ pool, adapter });
      throw new TypeError('The cloud adapter factory returned no adapter.');
    }
    const record = {
      pool,
      adapter,
      channel,
      cloudSubject,
      connectionGeneration: handle.connectionGeneration,
    };
    this.#records.set(handle.providerId, record);
    this.#retire(previous);
    return record;
  }

  async #invoke(domain, method, input, options) {
    if (this.#closed) {
      throw transportUnavailable('The cloud transport provider is closed.', 'transport-provider-closed');
    }
    const providerId = providerIdFrom(input, options);
    const handle = await this.#connection.resolve({ providerId });
    const record = this.#recordFor(handle);
    const fn = record.adapter?.[domain]?.[method];
    if (typeof fn !== 'function') {
      throw transportUnavailable(
        `The vendored cloud adapter does not implement ${domain}.${method}.`,
        'transport-method-missing',
      );
    }
    const reference = publicInput(input);
    if (method === 'downloadFile') {
      const downloadOptions = publicInput(options);
      return fn.call(record.adapter[domain], reference, downloadOptions);
    }
    if (method === 'capacity') return fn.call(record.adapter[domain]);
    return fn.call(record.adapter[domain], reference);
  }

  async close() {
    if (this.#closed) return;
    this.#closed = true;
    const records = [...this.#records.values()];
    this.#records.clear();
    await Promise.all([
      ...records.map((record) => this.#closeRecord(record)),
      ...this.#retiring,
    ]);
  }
}

export function createEcpanCloudTransportProvider(options) {
  return new EcpanCloudTransportProvider(options);
}
