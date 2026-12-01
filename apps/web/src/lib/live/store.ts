import { openDB, type IDBPDatabase } from 'idb';
import type { MatchOp } from '@volleyscope/domain';

/**
 * Local event store (IndexedDB). An op is written here BEFORE the UI shows it as recorded,
 * so nothing is lost if the network, the tab or the battery dies.
 *   status 'pending'   → in the outbox, not yet acknowledged by the server
 *   status 'confirmed' → acknowledged, has a serverSeq
 *   status 'rejected'  → the server refused it (kept for inspection, excluded from replay)
 */
export type StoredOp = MatchOp & { matchId: string; status: 'pending' | 'confirmed' | 'rejected'; rejectReason?: string };

interface Schema {
  ops: { key: string; value: StoredOp; indexes: { byMatch: string } };
  meta: { key: string; value: { key: string; value: unknown } };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;
function db() {
  dbp ??= openDB<Schema>('volleyscope-live', 1, {
    upgrade(d) {
      const ops = d.createObjectStore('ops', { keyPath: 'id' });
      ops.createIndex('byMatch', 'matchId');
      d.createObjectStore('meta', { keyPath: 'key' });
    },
  });
  return dbp;
}

export const localStore = {
  async opsFor(matchId: string): Promise<StoredOp[]> {
    return (await db()).getAllFromIndex('ops', 'byMatch', matchId);
  },
  async put(op: StoredOp) {
    await (await db()).put('ops', op);
  },
  async putMany(ops: StoredOp[]) {
    const t = (await db()).transaction('ops', 'readwrite');
    await Promise.all([...ops.map((o) => t.store.put(o)), t.done]);
  },
  /** Atomically allocate the next per-device sequence number. */
  async nextSeq(deviceId: string): Promise<number> {
    const t = (await db()).transaction('meta', 'readwrite');
    const key = `seq:${deviceId}`;
    const cur = ((await t.store.get(key))?.value as number | undefined) ?? 0;
    await t.store.put({ key, value: cur + 1 });
    await t.done;
    return cur;
  },
  async getMeta<T>(key: string): Promise<T | undefined> {
    return (await (await db()).get('meta', key))?.value as T | undefined;
  },
  async setMeta(key: string, value: unknown) {
    await (await db()).put('meta', { key, value });
  },
};
