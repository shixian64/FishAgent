import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { PostgresStore } from '../src/store-postgres.js';

for (const backend of ['memory', 'postgres'] as const) {
  test(`${backend}: chat titles use the seller's catalog only when the IM title is missing`, {
    skip: backend === 'postgres' && !process.env.FISHAGENT_CHAT_TEST_DATABASE_URL,
  }, async () => {
    const store = backend === 'memory' ? new MemoryStore() : new PostgresStore(process.env.FISHAGENT_CHAT_TEST_DATABASE_URL!);
    try {
      const makeSeller = async () => {
        const ref = randomUUID();
        const admin = await store.createAdmin({ email: `${ref}@example.test`, passwordHash: 'fixture', displayName: 'Seller' });
        const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: ref });
        return { adminId: admin.id, accountId: account.id };
      };
      const a = await makeSeller(), b = await makeSeller();
      const put = (ref: string, title?: string) => store.upsertExternalConversation({ ...a, buyerRef: 'buyer', externalConversationRef: randomUUID(), itemRef: ref, itemTitle: title });
      const historical = await put('shared', '  ');
      const titled = await put('shared', 'IM title');
      const missing = await put('other-only');
      await store.createProduct({ ...b, externalProductRef: 'shared', title: 'Wrong seller' });
      await store.createProduct({ ...b, externalProductRef: 'other-only', title: 'Private title' });
      await store.createProduct({ ...a, externalProductRef: 'shared', title: 'Catalog title' });
      const list = await store.listConversations(a.adminId, { accountId: a.accountId });
      assert.equal(list.items.length, 3);
      for (const [id, expected] of [[historical.id, 'Catalog title'], [titled.id, 'IM title'], [missing.id, undefined]] as const) {
        assert.equal(list.items.find(row => row.id === id)?.itemTitle, expected);
        assert.equal((await store.getConversation(a.adminId, id))?.itemTitle, expected);
        assert.equal((await store.markConversationRead(a.adminId, id))?.itemTitle, expected);
      }
      assert.equal(await store.getConversation(b.adminId, historical.id), undefined);
    } finally { if (store instanceof PostgresStore) await store.close(); }
  });
}
