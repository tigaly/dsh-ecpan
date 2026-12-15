import { CLOUD_RESOURCE_KINDS } from './constants.mjs';
import { assert, assertAllowedKeys, assertPlainObject, normalizeIdentifier } from './internal.mjs';

/**
 * A URL-free structured cloud resource reference.
 * @example { kind: 'group-file', id: 'f-1', groupId: 'g-1', dirId: 'd-1' }
 */
export function createResourceRef(input) {
  assertPlainObject(input, 'resource');
  assertAllowedKeys(input, ['kind', 'id', 'parentId', 'groupId', 'dirId'], 'resource');
  const kind = normalizeIdentifier(input.kind, 'resource.kind', { maximum: 64 });
  assert(/^[a-z][a-z0-9-]{0,63}$/u.test(kind), 'resource.kind must be lower kebab-case.');
  const output = { kind, id: normalizeIdentifier(input.id, 'resource.id', { maximum: 512 }) };
  for (const key of ['parentId', 'groupId', 'dirId']) {
    if (input[key] !== undefined) output[key] = normalizeIdentifier(input[key], `resource.${key}`, { maximum: 512 });
  }
  return Object.freeze(output);
}

/** The four Grant resource kinds are a closed vocabulary. */
export function isGrantResourceKind(kind) {
  return CLOUD_RESOURCE_KINDS.includes(kind);
}
