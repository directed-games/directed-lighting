// Records the original value of every game-owned property the rig overwrites, so a
// before/after toggle can revert them and reapply the rig's values later.

/**
 * @returns {{
 *   set(target: object, key: string, value: any): void,
 *   add(entry: { apply(): void, revert(): void, target?: object }): void,
 *   revert(): void,
 *   reapply(): void,
 *   has(target: object, key: string): boolean,
 *   original(target: object, key: string): any,
 *   value(target: object, key: string): any,
 *   forget(target: object, key?: string): void,
 *   restore(target: object): void,
 * }}
 */
export function createLedger() {
  // target -> key -> { original, value }
  const records = new Map();
  const entries = [];

  function set(target, key, value) {
    let keys = records.get(target);
    if (!keys) { keys = new Map(); records.set(target, keys); }
    const rec = keys.get(key);
    if (rec) rec.value = value;
    else keys.set(key, { original: target[key], value });
    target[key] = value;
  }

  function add(entry) {
    entries.push(entry);
    entry.apply();
  }

  function revert() {
    for (const [target, keys] of records) {
      for (const [key, rec] of keys) target[key] = rec.original;
    }
    for (let i = entries.length - 1; i >= 0; i--) entries[i].revert();
  }

  function reapply() {
    for (const [target, keys] of records) {
      for (const [key, rec] of keys) target[key] = rec.value;
    }
    for (const entry of entries) entry.apply();
  }

  function has(target, key) {
    const keys = records.get(target);
    return !!keys && keys.has(key);
  }

  function original(target, key) {
    const keys = records.get(target);
    const rec = keys && keys.get(key);
    return rec ? rec.original : undefined;
  }

  function value(target, key) {
    const keys = records.get(target);
    const rec = keys && keys.get(key);
    return rec ? rec.value : undefined;
  }

  // Drops every record for `target` (or only `key` when given) without restoring anything, so an
  // unloaded object is not kept alive. When `key` is omitted, custom entries for `target` drop too.
  function forget(target, key) {
    if (key !== undefined) {
      const keys = records.get(target);
      if (keys) {
        keys.delete(key);
        if (!keys.size) records.delete(target);
      }
      return;
    }
    records.delete(target);
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].target === target) entries.splice(i, 1);
  }

  // Writes back every recorded original value on `target` (and reverts custom entries for it),
  // then forgets `target` so future revert/reapply calls no longer touch it.
  function restore(target) {
    const keys = records.get(target);
    if (keys) {
      for (const [key, rec] of keys) target[key] = rec.original;
      records.delete(target);
    }
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].target !== target) continue;
      entries[i].revert();
      entries.splice(i, 1);
    }
  }

  return { set, add, revert, reapply, has, original, value, forget, restore };
}
