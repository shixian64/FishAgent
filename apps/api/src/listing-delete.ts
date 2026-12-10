import type { Store } from './domain.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';
import { ServiceError } from './services.js';
import { createId, digestJson } from './security.js';

const unknown = () => new ServiceError(409, 'LISTING_DELETE_UNKNOWN', '删除结果待核对。请在闲鱼查看旧链接，不要重复删除或直接重发。');
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const platformId = (v: unknown) => typeof v === 'string' || Number.isSafeInteger(v) ? String(v) : '';

export async function deleteListing(store: Store, client: Pick<XianyuMtopClient, 'fetchItemDetail' | 'callApi'>,
  input: {adminId: string; productId: string; body: Record<string, unknown>; requestId: string; traceId: string}) {
  const { adminId, productId, body, requestId, traceId } = input;
  const p = await store.getProduct(adminId, productId);
  if (!p) throw new ServiceError(404, 'NOT_FOUND', '商品不存在或没有权限');
  const itemId = p.externalProductRef;
  if (!itemId || !/^[1-9][0-9]*$/.test(itemId) || body.confirmItemId !== itemId || body.accountId !== p.accountId)
    throw new ServiceError(422, 'LISTING_DELETE_CONFIRMATION', '所属账号或确认的商品编号不一致');
  if (p.listingDeleteState === 'pending') throw unknown();
  if (p.listingDeleteState === 'deleted') return { status: 'deleted', itemId };
  if (p.status !== 'published' || p.configVersion !== body.configVersion)
    throw new ServiceError(409, 'LISTING_CHANGED', '商品已变化，请刷新后重新确认');
  const account = await store.getAccount(adminId, p.accountId);
  const sellerId = [account?.platformUserId, account?.sellerRef].find(v => v && /^[1-9][0-9]*$/.test(v));
  const detail = await client.fetchItemDetail(adminId, p.accountId, itemId);
  const data = obj(detail.response?.data);
  if (!detail.success || !sellerId || platformId(obj(data.itemDO).itemId) !== itemId || platformId(obj(data.sellerDO).sellerId) !== sellerId)
    throw new ServiceError(409, 'LISTING_OWNER_UNVERIFIED', '无法从闲鱼确认商品及卖家归属，未发送删除请求');
  const desc = obj(data.itemDO).desc;
  const description = typeof desc === 'string' && desc.trim() && desc.length <= 20000 && !desc.includes('\0') ? desc : undefined;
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
