import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { PostgresStore } from '../src/store-postgres.js';
import { OrderService } from '../src/services.js';
import { OrderDeliveryService } from '../src/order-delivery.js';
import type { Store } from '../src/domain.js';
import type { AutomationExecutionPort } from '../src/product-automation.js';
import { testDatabase } from './invite-registration/test-support.mjs';

async function setup(store: Store, auditFails = false) {
  const admin = await store.createAdmin({ email: crypto.randomUUID()+'@example.test', passwordHash: 'test', displayName: 'Test' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: crypto.randomUUID() });
  const input = { adminId: admin.id, accountId: account.id, orderNo: crypto.randomUUID(), requestId: crypto.randomUUID(), traceId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID() };
  const order = await store.createOrder({ adminId: admin.id, order: { accountId: account.id, orderNo: input.orderNo, buyerName: 'Buyer', buyerId: 'buyer', itemId: 'item', itemTitle: 'Item', amountMinor: 123, paymentStatus: 'paid', orderStatus: 'open', afterSalesStatus: 'none', deliveryStatus: 'pending', deliveryType: 'no_logistics' } });
  let calls = 0;
  let release!: () => void, notify!: () => void;
  const received = new Promise<void>(res => { notify = res; });
  const hold = new Promise<void>(res => { release = res; });
  const execution = { confirmShipment: async () => { calls++; notify(); await hold; return { status: 'succeeded', externalRef: 'fake-receipt' }; } } as AutomationExecutionPort;
  const service = new OrderDeliveryService({ store, orders: new OrderService(store, {} as never, async () => ''), productAutomation: {} as never, execution, audit: async () => { if (auditFails) throw new Error('injected audit outage'); return ''; } });
  return { input, order, received, release, service, calls: () => calls };
}

for (const kind of ['memory', 'postgres']) {
  test(kind + ': in-flight cancel refused, audit failure never downgrades acknowledged shipment', { timeout: 30000, skip: kind === 'postgres' && !process.env.INVITE_TEST_DATABASE_URL }, async () => {
    const database = kind === 'postgres' ? await testDatabase() : undefined;
    const store = database ? new PostgresStore(database.url) : new MemoryStore();
    try {
      const f = await setup(store, true);
      const run = f.service.deliver(f.input);
      try {
        await Promise.race([f.received, run.then(() => { throw new Error('expected in-flight send'); })]);
        await assert.rejects(f.service.cancel(f.input), { code: 'DELIVERY_CANCEL_NOT_ALLOWED' });
        assert.equal((await store.getOrder(f.input.adminId, f.input.orderNo, f.input.accountId))?.deliveryStatus, 'reserving');
      } finally { f.release(); }
      const result = await run;
      assert.equal(result.record.status, 'succeeded');
      assert.equal(result.order?.deliveryStatus, 'delivered');
      assert.equal((await store.listAutoReplyOutboxByAggregate(result.record.idempotencyScope, f.order.id))[0]?.externalOutcome, 'known_success');
      assert.equal((await f.service.deliver(f.input)).idempotent, true);
      assert.equal(f.calls(), 1);

      const g = await setup(store);
      const pending = await store.createDeliveryRecord({ ...g.input, orderId: g.order.id, deliveryType: 'no_logistics', idempotencyScope: 'test', attempt: 1 });
      assert.equal((await g.service.cancel(g.input)).status, 'cancelled');
      assert.equal(await store.transitionPendingDelivery({ ...g.input, orderId: g.order.id, recordId: pending.id, target: 'running' }), undefined);
      assert.equal((await store.getOrder(g.input.adminId, g.input.orderNo, g.input.accountId))?.deliveryStatus, 'cancelled');
      assert.equal(g.calls(), 0);

      const h = await setup(store);
      const r = await store.createDeliveryRecord({ ...h.input, orderId: h.order.id, deliveryType: 'no_logistics', idempotencyScope: 'test', attempt: 1 });
      await store.transitionPendingDelivery({ ...h.input, orderId: h.order.id, recordId: r.id, target: 'running' });
      await assert.rejects(store.completeKnownDelivery({ ...h.input, orderId: h.order.id, recordId: r.id, outboxId: crypto.randomUUID(), workerId: 'missing' }), /DELIVERY_FINALIZATION_CONFLICT/);
      assert.equal((await store.getOrder(h.input.adminId, h.input.orderNo, h.input.accountId))?.deliveryStatus, 'reserving');
      assert.equal((await store.listDeliveryRecords(h.input.adminId, h.input))[0]?.status, 'running');
    } finally { if (store instanceof PostgresStore) await store.close(); await database?.close(); }
  });
}
