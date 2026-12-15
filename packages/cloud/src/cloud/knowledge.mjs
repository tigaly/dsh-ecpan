import { CloudError, createCoverage } from '../contract/index.mjs';

/**
 * Bounded knowledge scan over the published transport.
 *
 * Ported from `dsh-im`'s `service-knowledge.mjs` with the *semantics* preserved
 * verbatim, because those semantics are the security-relevant part:
 *
 * - a scan is budgeting (`maxRoots`/`maxDepth`/`maxItemsPerRoot`/`maxDurationMs`),
 *   and an exhausted budget reports `complete:false` instead of a truncated list
 *   that looks complete;
 * - a group directory listing has no completeness cursor, so even a fully walked
 *   local queue stays `complete:'unknown'` (`service-knowledge.mjs:194-200`, G4);
 * - two resources with the same exact name raise `AMBIGUOUS_NAME` with candidates
 *   instead of silently picking one (G6, `service-knowledge.mjs:67-84`);
 * - `recursive` is part of a root's identity, so a recursive root and the exact
 *   same `parentId` are different roots (`service-knowledge.mjs:13-22`).
 */

export const KNOWLEDGE_LIMITS = Object.freeze({
  maxRoots: 4,
  maxDepth: 6,
  maxItemsPerRoot: 2_000,
  maxItems: 8_000,
  maxDurationMs: 30_000,
  maxConcurrency: 1,
});

export function knowledgeRootId(resource) {
  if (resource?.kind === 'drive-root') {
    return `drive-${resource.parentId}${resource.recursive ? '-recursive' : ''}`;
  }
  if (resource?.kind === 'group-space') return `group-${resource.groupId}-${resource.dirId}`;
  return null;
}

export function knowledgeRootsFromGrant(grant) {
  if (!grant?.scopes?.includes('knowledge.read') || !Array.isArray(grant.resources)) return [];
  const roots = [];
  for (const resource of grant.resources) {
    const rootId = knowledgeRootId(resource);
    if (!rootId) continue;
    roots.push(Object.freeze({ rootId, resource }));
  }
  return roots;
}

/** A scan budget that can be exhausted by items or by wall clock. */
export class ScanBudget {
  constructor({ maxItems = KNOWLEDGE_LIMITS.maxItems, maxDurationMs = KNOWLEDGE_LIMITS.maxDurationMs, now = Date.now } = {}) {
    if (!Number.isSafeInteger(maxItems) || maxItems < 1) throw new TypeError('maxItems must be positive');
    if (!Number.isSafeInteger(maxDurationMs) || maxDurationMs < 1) throw new TypeError('maxDurationMs must be positive');
    if (typeof now !== 'function') throw new TypeError('now must be a function');
    this.maxItems = maxItems;
    this.maxDurationMs = maxDurationMs;
    this.now = now;
    this.startedAt = now();
    this.consumed = 0;
  }

  get remainingItems() {
    return Math.max(0, this.maxItems - this.consumed);
  }

  get remainingMs() {
    return Math.max(0, this.maxDurationMs - (this.now() - this.startedAt));
  }

  consume(count) {
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('count must be a non-negative integer');
    this.consumed += count;
  }

  assertActive() {
    if (this.remainingMs <= 0) {
      throw new CloudError('TOO_LARGE', 'The knowledge scan exceeded its time budget.', { reason: 'scan-timeout' });
    }
    if (this.remainingItems <= 0) {
      throw new CloudError('TOO_LARGE', 'The knowledge scan exceeded its item budget.', { reason: 'scan-quota' });
    }
  }
}

function publicCandidate(root, item, parentPath) {
  return {
    rootId: root.rootId,
    kind: root.resource.kind,
    appFileId: item.appFileId ?? null,
    fileId: item.fileId ?? item.id ?? null,
    parentId: item.parentId ?? null,
    dirId: item.dirId ?? null,
    groupId: item.groupId ?? null,
    rootUsn: item.rootUsn ?? null,
    fileType: item.fileType ?? null,
    diskType: item.diskType ?? null,
    version: item.version ?? null,
    fileName: item.fileName ?? item.name ?? null,
    fileSize: item.fileSize ?? null,
    fileMd5: item.fileMd5 ?? null,
    parentPath,
  };
}

function matches(candidate, query, exactName) {
  const name = candidate.fileName ?? '';
  if (exactName !== undefined && exactName !== null) return name === exactName;
  if (!query) return true;
  return String(name).toLocaleLowerCase().includes(String(query).toLocaleLowerCase());
}

function duplicateNameError(candidates) {
  const byName = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.groupId ?? ''}:${candidate.appFileId ?? candidate.fileId ?? ''}`;
    if (!byName.has(key)) byName.set(key, candidate);
  }
  if (byName.size <= 1) return null;
  return new CloudError('AMBIGUOUS_NAME',
    'More than one knowledge resource has the requested exact name.', {
      candidates: [...byName.values()].map((candidate) => ({
        rootId: candidate.rootId,
        title: candidate.fileName,
        parentPath: candidate.parentPath,
        fileSize: candidate.fileSize,
        fileMd5: candidate.fileMd5,
      })),
    });
}

async function scanDriveRoot({ root, driveList, query, exactName, budget, state, signal }) {
  const found = [];
  const queue = [{ parentId: root.resource.parentId, depth: 0, parentPath: '' }];
  const visited = new Set();
  let complete = true;
  while (queue.length > 0) {
    if (signal?.aborted) throw signal.reason;
    const current = queue.shift();
    if (visited.has(current.parentId)) continue;
    visited.add(current.parentId);
    let page = 1;
    let pageComplete = false;
    while (!pageComplete) {
      try {
        budget.assertActive();
      } catch (error) {
        if (error?.code !== 'TOO_LARGE') throw error;
        complete = false;
        break;
      }
      if (state.count >= state.maxItemsPerRoot) {
        complete = false;
        break;
      }
      const result = await driveList({
        parentId: current.parentId,
        page,
        pageSize: Math.min(50, state.maxItemsPerRoot - state.count, budget.remainingItems),
      });
      const items = Array.isArray(result?.items) ? result.items : [];
      state.count += items.length;
      if (items.length > 0) budget.consume(items.length);
      for (const item of items) {
        if (item.fileType === 1) {
          if (root.resource.recursive && current.depth < state.maxDepth) {
            queue.push({
              parentId: item.appFileId,
              depth: current.depth + 1,
              parentPath: current.parentPath ? `${current.parentPath}/${item.fileName ?? item.name}` : (item.fileName ?? item.name),
            });
          } else if (root.resource.recursive) {
            complete = false;
          }
        } else {
          const candidate = publicCandidate(root, item, current.parentPath);
          if (matches(candidate, query, exactName)) found.push(candidate);
        }
      }
      pageComplete = result?.complete === true;
      if (!pageComplete && items.length === 0) {
        complete = false;
        break;
      }
      const nextPage = result?.nextPage ?? page + 1;
      if (!Number.isSafeInteger(nextPage) || nextPage <= page) {
        complete = false;
        break;
      }
      page = nextPage;
      if (state.count >= state.maxItemsPerRoot) {
        if (!pageComplete) complete = false;
        break;
      }
    }
    if (!complete && state.count >= state.maxItemsPerRoot) break;
  }
  if (queue.length > 0) complete = false;
  return { matches: found, complete, scannedCount: state.count };
}

async function scanGroupRoot({ root, groupsList, query, exactName, budget, state, signal }) {
  const found = [];
  const queue = [{ dirId: root.resource.dirId, depth: 0, parentPath: '' }];
  const visited = new Set();
  let truncated = false;
  while (queue.length > 0) {
    if (signal?.aborted) throw signal.reason;
    const current = queue.shift();
    if (visited.has(current.dirId)) continue;
    visited.add(current.dirId);
    try {
      budget.assertActive();
    } catch (error) {
      if (error?.code !== 'TOO_LARGE') throw error;
      truncated = true;
      break;
    }
    if (state.count >= state.maxItemsPerRoot) {
      truncated = true;
      break;
    }
    const result = await groupsList({ groupId: root.resource.groupId, dirId: current.dirId });
    const received = Array.isArray(result?.items) ? result.items : [];
    const available = Math.min(state.maxItemsPerRoot - state.count, budget.remainingItems);
    const items = received.slice(0, available);
    if (items.length < received.length) truncated = true;
    state.count += items.length;
    if (items.length > 0) budget.consume(items.length);
    for (const item of items) {
      if (item.type === 'directory') {
        if (current.depth < state.maxDepth) {
          queue.push({
            dirId: item.id,
            depth: current.depth + 1,
            parentPath: current.parentPath ? `${current.parentPath}/${item.name}` : item.name,
          });
        } else truncated = true;
      } else {
        const candidate = publicCandidate(root, item, current.parentPath);
        if (matches(candidate, query, exactName)) found.push(candidate);
      }
    }
  }
  if (queue.length > 0) truncated = true;
  // The provider has no completeness cursor. A fully walked local queue is still
  // "unknown"; a truncated walk is explicitly incomplete.
  return { matches: found, complete: truncated ? false : 'unknown', scannedCount: state.count };
}

/**
 * Scan one root.
 *
 * @param {object} options
 * @param {{rootId:string, resource:object}} options.root
 * @param {Function} options.driveList transport `drive.list`
 * @param {Function} options.groupsList transport `groups.list`
 */
export async function scanKnowledgeRoot({
  root,
  driveList,
  groupsList,
  query = '',
  exactName,
  maxDepth = KNOWLEDGE_LIMITS.maxDepth,
  maxItemsPerRoot = KNOWLEDGE_LIMITS.maxItemsPerRoot,
  budget,
  now = Date.now,
  signal,
}) {
  const ownBudget = budget ?? new ScanBudget({ maxItems: maxItemsPerRoot, now });
  const state = { count: 0, maxDepth, maxItemsPerRoot };
  const scanned = root.resource.kind === 'drive-root'
    ? await scanDriveRoot({ root, driveList, query, exactName, budget: ownBudget, state, signal })
    : await scanGroupRoot({ root, groupsList, query, exactName, budget: ownBudget, state, signal });
  if (exactName !== undefined && exactName !== null) {
    const ambiguity = duplicateNameError(scanned.matches);
    if (ambiguity) throw ambiguity;
  }
  return {
    ...scanned,
    coverage: createCoverage({ complete: scanned.complete, scannedCount: scanned.scannedCount }),
  };
}

/** A URL-free reference for a knowledge hit, used by `knowledge.read`. */
export function knowledgeItemReference(candidate) {
  if (String(candidate.rootId).startsWith('drive-')) {
    return {
      appFileId: candidate.appFileId,
      parentId: candidate.parentId,
      fileType: candidate.fileType ?? 2,
      diskType: candidate.diskType ?? 1,
      name: candidate.fileName,
      fileMd5: candidate.fileMd5 ?? null,
    };
  }
  return {
    id: candidate.fileId ?? candidate.appFileId,
    groupId: candidate.groupId,
    dirId: candidate.dirId ?? 0,
    name: candidate.fileName,
    fileMd5: candidate.fileMd5 ?? null,
  };
}
