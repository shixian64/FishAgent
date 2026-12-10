import type { Store } from './domain.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';
import { ServiceError } from './services.js';
import { createId, digestJson } from './security.js';

const unknown = () => new ServiceError(409, 'LISTING_DELETE_UNKNOWN', '删除结果待核对。请在闲鱼查看旧链接，不要重复删除或直接重发。');
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const platformId = (v: unknown) => typeof v === 'string' || Number.isSafeInteger(v) ? String(v) : '';

type Input = {adminId: string; productId: string; body: Record<string, unknown>; requestId: string; traceId: string};
type Client = Pick<XianyuMtopClient, 'fetchItemDetail' | 'callApi'>;
const text = (v: unknown): v is string => typeof v === 'string' && Boolean(v.trim()) && v.length <= 20000 && !v.includes('\0');
const changed = () => new ServiceError(409, 'LISTING_CHANGED', '商品已变化，请刷新后重新确认');

async function target(store: Store, {adminId, productId, body}: Input) {
  const p = await store.getProduct(adminId, productId);
  if (!p) throw new ServiceError(404, 'NOT_FOUND', '商品不存在或没有权限');
  const itemId = p.externalProductRef;
  if (!itemId || !/^[1-9][0-9]*$/.test(itemId) || body.confirmItemId !== itemId || body.accountId !== p.accountId)
    throw new ServiceError(422, 'LISTING_DELETE_CONFIRMATION', '所属账号或确认的商品编号不一致');
  return {p,itemId};
}

async function readDetail(store: Store, client: Client, adminId: string, accountId: string, itemId: string) {
  const account = await store.getAccount(adminId, accountId);
  const sellerId = [account?.platformUserId, account?.sellerRef].find(v => v && /^[1-9][0-9]*$/.test(v));
  if (!sellerId) throw new ServiceError(409, 'LISTING_OWNER_UNVERIFIED', '无法核实店铺身份');
  const detail = await client.fetchItemDetail(adminId, accountId, itemId);
  const data = obj(detail.response?.data);
  const item = obj(data.itemDO);
  const verified = detail.success && platformId(item.itemId) === itemId && platformId(obj(data.sellerDO).sellerId) === sellerId;
  return {verified, item, detail};
}

export async function previewDeleteListing(store: Store, client: Client, input: Input) {
  const {p,itemId} = await target(store,input);
  if (p.status !== 'published' || p.listingDeleteState || p.configVersion !== input.body.configVersion) throw changed();
  const {item,verified} = await readDetail(store,client,input.adminId,p.accountId,itemId);
  if (!verified) throw new ServiceError(409,'LISTING_OWNER_UNVERIFIED','无法核实线上商品和卖家，未发送删除请求');
  // Rich text and local list summaries cannot establish completeness of a backup.
  return {itemId, description: text(item.desc) && !item.richTextDesc ? item.desc : null};
}

export async function reconcileDeleteListing(store: Store, client: Client, input: Input) {
  return store.withListingDeleteLock(input.productId, async () => {
    const {p,itemId} = await target(store,input);
    const {adminId,productId,body,requestId,traceId} = input;
    if (p.listingDeleteState !== 'pending' || p.configVersion !== body.configVersion) throw changed();
    const {item,verified,detail} = await readDetail(store,client,adminId,p.accountId,itemId);
    const attested = body.mode === 'seller-confirmed-deleted';
    let status: 'online' | 'archived';
    if (verified && item.itemStatusStr === '在线') {
      if (attested) throw new ServiceError(409,'LISTING_STILL_ONLINE','闲鱼详情仍显示在线，不能归档');
      status = 'online';
    } else if (attested && body.confirmation === '我已在闲鱼卖家端确认永久删除' && !detail.accountInvalid && !detail.success) {
      // No known remote tombstone contract. A seller attestation is a local decision, not a proven MTOP deletion.
      status = 'archived';
    } else {
      throw new ServiceError(409,'LISTING_DELETE_UNRESOLVED','未取得同账号同编号的在线证据；仅凭访问失败、列表消失或下架不能确认永久删除。请到官方卖家端核实。');
    }
    await store.recordAudit({id:createId(), actorType:'admin', actorId:adminId, accountId:p.accountId,
      action:status === 'online' ? 'product.delete.reconciled_online' : 'product.delete.seller_attested_archive',
      targetRef:productId,requestId,traceId,payloadDigest:digestJson({itemId,version:p.configVersion,status}),createdAt:new Date().toISOString()});
    if (!await store.transitionListingDelete({adminId, accountId:p.accountId, productId, itemId,change:{to:status === 'online'?'rejected':'deleted'}})) throw changed();
    return {status,itemId};
  });
}

export async function deleteListing(store: Store, client: Client, input: Input) {
  return store.withListingDeleteLock(input.productId, () => deleteLocked(store, client, input));
}
async function deleteLocked(store: Store, client: Client, input: Input) {
  const { adminId, productId, body, requestId, traceId } = input;
  const {p,itemId} = await target(store,input);
  if (p.listingDeleteState === 'pending') throw unknown();
  if (p.listingDeleteState === 'deleted') return { status: 'deleted', itemId };
  const preview = await previewDeleteListing(store,client,input);
  const description = body.backupDescription;
  if (!text(description) || (preview.description !== null
      ? description !== preview.description
      : body.manualBackup !== true))
    throw new ServiceError(409,'LISTING_BACKUP_REQUIRED','删除前请核对完整原文；无法读取纯文本时请手动补齐备份。原文已经变化时请重新打开确认。');
  const key = { adminId, accountId: p.accountId, productId, itemId };
  await store.recordAudit({ id: createId(), actorType: 'admin', actorId: adminId, accountId: p.accountId,
    action: 'product.delete.requested', targetRef: productId, requestId, traceId, payloadDigest: digestJson({itemId}), createdAt: new Date().toISOString() });
  if (!await store.transitionListingDelete({...key, change: {to: 'pending', version: p.configVersion, description}}))
    throw new ServiceError(409, 'LISTING_CHANGED', '商品已变化或正在删除，请刷新');
  // Durable claim precedes the only network write. Never replay after a lost response.
  const result = await client.callApi(adminId, p.accountId, 'com.taobao.idle.item.delete', '1.1', {itemId}, {},
    { singleAttempt: true, referer: 'https://www.goofish.com/item?id=' + itemId }).catch(() => { throw unknown(); });
  const bodyData = result.response?.data;
  const flags = [bodyData, obj(bodyData).success, obj(bodyData).result, obj(obj(bodyData).result).success];
  const explicitlyNegative = flags.some(flag => flag === false || flag === 'false');
  const businessRejection = result.errorCode === 'MTOP_BUSINESS_ERROR' && Array.isArray(result.response?.ret)
    && result.response.ret.some(v => String(v).startsWith('FAIL_BIZ_'));
  const rejected = result.accountInvalid || result.errorCode === 'MTOP_PERMISSION_DENIED' || businessRejection || explicitlyNegative;
  if (rejected) {
    if (!await store.transitionListingDelete({...key, change: {to:'rejected'}})) throw unknown();
    throw new ServiceError(409, 'LISTING_DELETE_REJECTED', '闲鱼未接受删除；请核对账号登录、商品状态后再操作');
  }
  if (!result.success || !result.response || bodyData == null || (typeof bodyData !== 'object' && bodyData !== true) || Array.isArray(bodyData)) throw unknown();
  if (!await store.transitionListingDelete({...key, change:{to:'deleted'}})) throw unknown();
  return { status: 'deleted', itemId };
}
