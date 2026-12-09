import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { MemoryStore } from '../src/store-memory.js';
import { PostgresStore } from '../src/store-postgres.js';
import { ProductSyncService } from '../src/services.js';
import type { XianyuProductItem } from '../src/domain.js';

// Optional dedicated throwaway DB (already migrated). Never uses production DATABASE_URL.
const db = process.env.PRODUCT_SYNC_TEST_DATABASE_URL;
for (const mode of ['memory', 'postgres'] as const) test(`product sync cursor, atomic ranks, config versions and local drafts (${mode})`, { skip: mode === 'postgres' && !db, timeout: 30_000 }, async t => {
  const store = mode === 'memory' ? new MemoryStore() : new PostgresStore(db!);
  if (store instanceof PostgresStore) {
    store.pool.options.max = 1; // any nested pool read while holding a client will deadlock
    t.after(() => store.close());
  }
  const token = randomUUID();
  const admin = await store.createAdmin({ email: token + '@example.test', displayName: 'Sync fixture', passwordHash: 'unused' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: token });
  const scope = { adminId: admin.id, accountId: account.id };
  const syncedAt = new Date().toISOString();
  const item = (externalProductRef: string, xianyuListRank: number): XianyuProductItem => ({ externalProductRef, title: externalProductRef,
    sourcePayloadDigest: externalProductRef, imageUrls: [], attributes: {}, xianyuUpdatedAt: syncedAt, xianyuListRank });
  const a = (await store.upsertExternalProduct({ ...scope, syncedAt, item: item('A', 2) })).product;
  const b = (await store.upsertExternalProduct({ ...scope, syncedAt, item: item('B', 1) })).product;
  await store.createProduct({ ...scope, title: 'local draft', externalProductRef: 'draft' });
  const w1 = (await store.productSyncWindow(admin.id, account.id, 1))!;
  const w2 = (await store.productSyncWindow(admin.id, account.id, 1))!;
  assert.equal(await store.applyProductSyncWindow({ ...scope, token: w1.token, syncedAt, items: [item('obsolete', 1)] }), undefined);
  const next = { token: randomUUID(), pageNumber: 2, pageSize: 1 };
  const first = await store.applyProductSyncWindow({ ...scope, token: w2.token, syncedAt, items: [{ ...item('A', 1), sourcePayloadDigest: 'different-raw-card' }, item('draft', 3)], next });
  assert.deepEqual(first?.map(r => r.action), ['unchanged', 'skipped_local_draft']);
  assert.equal(first?.[0]?.product.configVersion, a.configVersion);
  assert.equal((await store.getProduct(admin.id, a.id))?.xianyuListRank, 2);
  assert.equal(await store.productSyncWindow(admin.id, account.id, 999, w2.token), undefined);
  assert.deepEqual(await store.productSyncWindow(admin.id, account.id, 999, next.token), next);
  const invalid = { ...item('invalid', 2), attributes: { bad: BigInt(1) } };
  await assert.rejects(store.applyProductSyncWindow({ ...scope, token: next.token, syncedAt, items: [{ ...item('B', 2), title: 'rolled back' }, invalid] }));
  assert.equal((await store.getProduct(admin.id, b.id))?.title, 'B');
  assert.equal((await store.getProduct(admin.id, b.id))?.xianyuListRank, 1);
  const second = await store.applyProductSyncWindow({ ...scope, token: next.token, syncedAt, items: [item('B', 2)] });
  assert.equal(second?.[0]?.action, 'unchanged');
  assert.equal((await store.getProduct(admin.id, a.id))?.xianyuListRank, 1);
  assert.equal((await store.getProduct(admin.id, b.id))?.xianyuListRank, 2);
  assert.equal(await store.productSyncWindow(admin.id, account.id, 1, next.token), undefined);
});

test('service continues past default listing 400 and rejects stale cursors', async () => {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: '401@example.test', displayName: 'Sync', passwordHash: 'unused' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller' });
  const scope = { adminId: admin.id, accountId: account.id, requestId: 'test', traceId: 'test' };
  const calls: number[] = [];
  const fetchItemsAll = async (_a: string, _b: string, size: number, _limit: number, start: number) => {
    calls.push(start);
    assert.equal(size, 20);
    const count = start === 1 ? 400 : 1;
    return { pages: Array.from({ length: start === 1 ? 20 : 1 }, () => ({ success: true })), hasMore: start === 1,
      items: Array.from({ length: count }, (_, i) => { const n = (start - 1) * size + i + 1;
        return { externalProductRef: String(n), title: String(n), xianyuUpdatedAt: '2026-01-01T00:00:00Z', xianyuListRank: n, sourcePayloadDigest: String(n) }; }) };
  };
  const service = new ProductSyncService(store, { fetchItemsAll } as never, async () => '');
  const first = await service.sync(scope);
  assert.equal(first.createdCount, 400); assert.equal(first.nextPageNumber, 21);
  const second = await service.sync({ ...scope, cursor: first.nextCursor, pageSize: 1 });
  assert.equal(second.createdCount, 1); assert.equal(second.pageNumber, 21); assert.equal(second.hasMore, false);
  assert.deepEqual(calls, [1, 21]);
  assert.equal(second.items[0]?.xianyuListRank, 401);
  await assert.rejects(service.sync({ ...scope, cursor: first.nextCursor }), { code: 'PRODUCT_SYNC_SUPERSEDED' });
});
