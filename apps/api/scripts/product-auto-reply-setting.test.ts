import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { ProductService } from '../src/services.js';

test('reply switch is scoped, versioned, strictly boolean, and survives platform sync', async () => {
  const store = new MemoryStore();
  const products = new ProductService(store, async () => 'audit');
  const admin = await store.createAdmin({ email: 'seller@example.test', passwordHash: 'fixture', displayName: 'Seller' });
  const other = await store.createAdmin({ email: 'other@example.test', passwordHash: 'fixture', displayName: 'Other' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller' });
  const otherAccount = await store.createAccount({ adminId: other.id, platform: 'xianyu', sellerRef: 'other' });
  const scope = { adminId: admin.id, accountId: account.id };
  const item = { externalProductRef: 'item-123', externalProductRefs: ['old-identity'], title: 'shared title', imageUrls: [], attributes: {}, sourcePayloadDigest: 'old' };
  const sync = (title: string) => store.upsertExternalProduct({ ...scope, item: { ...item, title }, syncedAt: new Date().toISOString() });
  const initial = (await sync(item.title)).product;
  await store.upsertExternalProduct({ adminId: other.id, accountId: otherAccount.id, item, syncedAt: new Date().toISOString() });
  const enabled = (ref: string) => store.isProductAutoReplyEnabled(admin.id, account.id, ref);
  const write = (value: unknown, version: number) => products.update({ ...scope, productId: initial.id, expectedConfigVersion: version, patch: { autoReplyEnabled: value }, requestId: 'req', traceId: 'trace' });
  assert.equal(initial.autoReplyEnabled, true);
  for (const invalid of [null, 0, 'false']) {
    await assert.rejects(write(invalid, initial.configVersion), { code: 'VALIDATION_FAILED' });
  }
  const updated = await write(false, initial.configVersion);
  assert.equal(updated.autoReplyEnabled, false);
  await assert.rejects(write(true, initial.configVersion), { code: 'PRODUCT_VERSION_CONFLICT' });
  // A previously seen alias still identifies this listing after the canonical ref rotates.
  const resynced = (await store.upsertExternalProduct({ ...scope, item: { ...item, externalProductRef: 'new-id', title: 'new title' }, syncedAt: new Date().toISOString() })).product;
  assert.equal(resynced.id, initial.id);
  assert.equal(resynced.autoReplyEnabled, false);
  assert.equal((await products.list(admin.id, { accountId: account.id })).items[0].autoReplyEnabled, false);
  for (const ref of [initial.id, item.externalProductRef, 'old-identity', 'new-id']) assert.equal(await enabled(ref), false);
  for (const unrelated of ['new title', 'item-12', 'unknown']) assert.equal(await enabled(unrelated), true);
  assert.equal(await store.isProductAutoReplyEnabled(other.id, otherAccount.id, item.externalProductRef), true);
  await assert.rejects(store.isProductAutoReplyEnabled(other.id, account.id, initial.id), /ACCOUNT_SCOPE_FORBIDDEN/);
  await assert.rejects(products.update({ adminId: other.id, accountId: account.id, productId: initial.id, expectedConfigVersion: resynced.configVersion, patch: { autoReplyEnabled: true }, requestId: 'req', traceId: 'trace' }), { code: 'FORBIDDEN' });
  assert.equal((await write(true, resynced.configVersion)).autoReplyEnabled, true);
  assert.equal(await enabled(item.externalProductRef), true);
});
