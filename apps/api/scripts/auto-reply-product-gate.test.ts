import assert from 'node:assert/strict';
import test from 'node:test';
import { XianyuImService } from '../src/xianyu-im-service.js';
import { MessageService } from '../src/messages.js';
import { MemoryStore } from '../src/store-memory.js';
import { AutoReplyService, type AutoReplyGenerator } from '../src/auto-reply.js';
import { ReliableExternalAutoReplySender } from '../src/auto-reply-outbox.js';
import { PRODUCT_AUTO_REPLY_DISABLED } from '../src/auto-reply-product-gate.js';

async function fixture() {
  const store = new MemoryStore();
  const admin = await store.createAdmin({ email: 'reply-gate@example.test', passwordHash: 'test', displayName: 'Seller' });
  const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: 'seller' });
  const scope = { adminId: admin.id, accountId: account.id };
  const product = await store.createProduct({ ...scope, title: 'same title', externalProductRef: 'item-A' });
  const flip = async (enabled: boolean) => {
    const latest = (await store.getProduct(admin.id, product.id))!;
    await store.updateProduct({ adminId: admin.id, productId: product.id, expectedConfigVersion: latest.configVersion, patch: { autoReplyEnabled: enabled } });
  };
  const chat = await store.createConversation({ ...scope, buyerRef: '7001', externalConversationRef: 'chat', itemRef: 'item-A', itemTitle: product.title });
  const messages = new MessageService(store, async () => 'audit');
  const inbound = async (key: string, productRef?: string) => {
    const result = await messages.importExternalMessage({ adminId: admin.id, conversationId: chat.id, direction: 'inbound', senderRole: 'buyer', bodyType: 'text', bodyText: '你好', productRef, source: 'system', externalMessageRef: key, traceId: key });
    return { adminId: admin.id, conversationId: chat.id, inboundMessageId: result.message.messageId };
  };
  let sent = 0, generated = 0;
  const sender = new ReliableExternalAutoReplySender(store, messages, async () => ({ externalMessageRef: 'reply-' + ++sent }));
  const service = (generate?: AutoReplyGenerator['generate']) => new AutoReplyService(store, messages, async () => 'audit', {
    sendMode: 'live', sender, replySegmentDelayMs: 0, sendDelaySeconds: 0, generator: { generate: generate ?? (async () => { generated++; return '您好'; }) },
  });
  return { store, scope, chat, product, messages, flip, inbound, sender, service, counts: () => ({ generated, sent }) };
}

test('muted product skips AI before generation, leaves chat usable, and replay stays skipped after re-enable', async () => {
  const f = await fixture(), service = f.service();
  await f.flip(false);
  const input = await f.inbound('first');
  const skipped = await service.processInbound(input);
  assert.equal(skipped.run.failureCode, PRODUCT_AUTO_REPLY_DISABLED);
  assert.equal(skipped.run.status, 'skipped');
  const manual = await f.messages.createMessage({ ...input, direction: 'outbound', senderRole: 'agent', bodyType: 'text', bodyText: '人工处理', source: 'human', traceId: 'manual', requestId: 'manual' });
  assert.ok(manual.message.messageId);
  await f.flip(true);
  assert.equal((await service.processInbound(input)).run.id, skipped.run.id);
  assert.deepEqual(f.counts(), { generated: 0, sent: 0 });
  assert.equal((await service.processInbound(await f.inbound('next'))).run.status, 'persisted');
  assert.equal(f.counts().sent, 1);
});

test('a message with an explicit different listing is not muted by an old conversation item or duplicate title', async () => {
  const f = await fixture();
  await f.flip(false);
  const disabled = await f.inbound('muted', 'item-A');
  const other = await f.inbound('allowed', 'item-B');
  assert.equal((await f.service().processInbound(disabled)).run.failureCode, PRODUCT_AUTO_REPLY_DISABLED);
  const allowed = await f.service().processInbound(other);
  assert.equal(allowed.run.status, 'persisted');
  assert.equal(allowed.context?.pendingBuyerMessages?.some(m => m.id === disabled.inboundMessageId), false);
  assert.equal(f.counts().sent, 1);
});

test('switch changed during generation fences send; change between segments preserves prior send', async () => {
  for (const betweenSegments of [false, true]) {
    const f = await fixture();
    if (betweenSegments) {
      const original = f.messages.createMessage.bind(f.messages);
      f.messages.createMessage = async input => { const msg = await original(input); if (input.source === 'ai') await f.flip(false); return msg; };
    }
    const service = f.service(async () => {
      if (!betweenSegments) await f.flip(false);
      return { text: '一。二。', segments: ['一。', '二。'] };
    });
    const result = await service.processInbound(await f.inbound('switch', f.product.id));
    assert.equal(result.run.failureCode, PRODUCT_AUTO_REPLY_DISABLED);
    assert.equal(f.counts().sent, betweenSegments ? 1 : 0);
    assert.equal(Boolean(result.run.outboundMessageId), betweenSegments);
  }
});

test('direct outbox checks and recovery dead-letter pending work while preserving a successful send', async () => {
  const f = await fixture();
  const base = { ...f.scope, conversation: f.chat, recipientRef: f.chat.buyerRef, text: '回复', traceId: 'trace', mode: 'live' as const, runId: 'run' };
  await f.sender.send({ ...base, requestId: 'sent' });
  await f.store.enqueueAutoReplyOutbox({ scope: 'auto_reply_send', aggregateType: 'auto_reply_run', aggregateId: 'run', operation: 'send_text', idempotencyKey: 'legacy', payload: { ...base, requestId: 'legacy', productRef: f.product.id } });
  await f.flip(false);
  const kept = await f.sender.recoverRun({ adminId: f.scope.adminId, runId: 'run' });
  assert.equal(kept.outboundMessageIds.length, 1);
  assert.equal((await f.store.getAutoReplyOutbox('auto_reply_send', 'legacy'))?.lastErrorCode, PRODUCT_AUTO_REPLY_DISABLED);
  await assert.rejects(f.sender.send({ ...base, requestId: 'blocked' }), { message: PRODUCT_AUTO_REPLY_DISABLED });
  assert.equal((await f.store.getAutoReplyOutbox('auto_reply_send', 'blocked'))?.status, 'dead_lettered');
  await f.flip(true);
  await f.sender.recoverRun({ adminId: f.scope.adminId, runId: 'run' });
  assert.equal(f.counts().sent, 1);
});

test('IM owner rechecks the product after socket reconnect; an automatic-delivery or manual write is not gated', async () => {
  const f = await fixture();
  await f.store.updateAccount(f.scope.adminId, f.scope.accountId, { status: 'connected' });
  const im = new XianyuImService(f.store, {} as never, f.messages);
  let sent = 0;
  (im as unknown as { ensureClient: () => Promise<unknown> }).ensureClient = async () => ({
    sendText: async (_c: string, _r: string, _t: string, _k: string, before?: () => Promise<void>) => {
      if (before) { await f.flip(false); await before(); }
      sent++;
      return { externalMessageRef: 'delivered.PNM' };
    },
  });
  const { adminId, accountId } = f.scope;
  await assert.rejects(im.sendAutoReplyText(adminId, accountId, f.chat.id, 'AI', 'ai-send', 'trace', f.product.id, f.chat.itemRef), { code: PRODUCT_AUTO_REPLY_DISABLED });
  assert.equal(sent, 0);
  assert.equal((await f.store.getAccount(adminId, accountId))?.status, 'connected');
  await im.sendExternalText(adminId, accountId, f.chat.id, 'fulfillment', 'delivery-send', 'trace');
  assert.equal(sent, 1);
});

test('backlogged inbound lookup is scoped and still respects an intervening human reply outside the latest page', async () => {
  const f = await fixture();
  const target = await f.inbound('delayed');
  // Platform timestamps may be behind: the later manual reply is identified by arrival cursor.
  const human = await f.store.createMessage({ ...f.scope, conversationId: f.chat.id, direction: 'outbound', senderRole: 'agent', source: 'human', bodyType: 'text', bodyText: 'already handled', createdAt: '2020-01-01T00:00:00Z' });
  for (let i = 0; i < 201; i++) {
    await f.store.createMessage({ ...f.scope, conversationId: f.chat.id, direction: 'inbound', senderRole: 'buyer', source: 'system', bodyType: 'text', createdAt: new Date(Date.now() + 60_000 + i).toISOString() });
  }
  const page = await f.store.listMessages(f.scope.adminId, f.chat.id, { limit: 200 });
  assert.ok(!page.items.some(m => m.id === target.inboundMessageId || m.id === human.message.id));
  const stranger = await f.store.createAdmin({ email: 'other@example.test', passwordHash: 'test', displayName: 'Other' });
  const otherChat = await f.store.createConversation({ ...f.scope, buyerRef: '7002' });
  for (const [adminId, conversationId] of [[stranger.id, f.chat.id], [f.scope.adminId, otherChat.id]] as const) {
    assert.equal(await f.store.getMessageById(adminId, conversationId, target.inboundMessageId), undefined);
    assert.equal(await f.store.findHumanReplyAfterMessage(adminId, conversationId, target.inboundMessageId), undefined);
  }
  assert.equal((await f.store.findHumanReplyAfterMessage(f.scope.adminId, f.chat.id, target.inboundMessageId))?.id, human.message.id);
  const result = await f.service().processInbound(target);
  assert.equal(result.inboundMessage.id, target.inboundMessageId);
  assert.equal(result.run.failureCode, 'AUTO_REPLY_CANCELLED_BY_HUMAN_REPLY');
  assert.equal(f.counts().sent, 0);
});
