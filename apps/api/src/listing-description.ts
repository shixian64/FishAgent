import type { Store, ProductRecord } from './domain.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';
import { ServiceError } from './services.js';

export interface DescriptionDraft { base: string; text: string; revision: number }
export interface DraftWrite { adminId: string; productId: string; itemId: string; expected: number; base: string; text: string }
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const id = (v: unknown) => typeof v === 'string' ? v : Number.isSafeInteger(v) ? String(v) : undefined;
const fail = (code: string, message: string) => new ServiceError(409, code, message);

export async function listingDescriptionProduct(store: Store, adminId: string, productId: string) {
  const p = await store.getProduct(adminId, productId);
  if (!p) throw new ServiceError(404, 'NOT_FOUND', '商品不存在或没有权限');
  if (p.status !== 'published' || !/^\d+$/.test(p.externalProductRef ?? '')) throw fail('LISTING_UNAVAILABLE', '仅支持具有原闲鱼商品编号的已发布商品');
  return p as ProductRecord & { externalProductRef: string };
}

// No image download, local catalog mutation, publication or fallback to list summaries.
export async function readListingDescription(store: Store, xianyu: Pick<XianyuMtopClient, 'fetchItemDetail'>, adminId: string, p: ProductRecord & { externalProductRef: string }) {
  const itemId = p.externalProductRef;
  const result = await xianyu.fetchItemDetail(adminId, p.accountId, itemId);
  if (!result.success) throw new ServiceError(result.accountInvalid ? 409 : 502, 'LISTING_READ_FAILED', result.accountInvalid ? '请先在账号管理完成登录或验证，再重新读取' : '无法读取闲鱼商品，请稍后重新核对');
  const item = object(object(result.response?.data).itemDO);
  if (id(item.itemId) !== itemId) throw fail('LISTING_ID_MISMATCH', '平台未返回匹配的原商品编号');
  if (typeof item.desc !== 'string' || item.desc.length > 20000 || (item.richTextDesc && item.richTextDesc !== item.desc)) throw fail('LISTING_TEXT_UNAVAILABLE', '无法确认完整的商品纯文本描述，请在闲鱼核对');
  const account = await store.getAccount(adminId,p.accountId);
  const sellerId = id(object(object(result.response?.data).sellerDO).sellerId);
  const expectedSeller = [account?.platformUserId, account?.sellerRef].find(v => v && /^\d+$/.test(v));
  if (expectedSeller && sellerId && sellerId !== expectedSeller) throw fail('LISTING_OWNER_MISMATCH','线上商品不属于当前闲鱼账号');
  return { itemId, description: item.desc, sellerVerified: Boolean(expectedSeller && sellerId === expectedSeller), checkedAt: new Date().toISOString() };
}

export async function saveDescriptionDraft(store: Store, adminId: string, p: ProductRecord & { externalProductRef: string }, body: Record<string, unknown>) {
  if (body.itemId !== p.externalProductRef) throw fail('LISTING_ID_MISMATCH', '商品编号已变更，请重新打开');
  const { base, text, revision } = body;
  if (typeof base !== 'string' || base.length > 20000 || typeof text !== 'string' || !text.trim() || text.length > 20000 ||
      base.includes('\0') || text.includes('\0') || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
    throw new ServiceError(422, 'INVALID_DESCRIPTION_DRAFT', '请输入有效的纯文本描述和草稿版本（本地上限 20000 字符）');
  const saved = await store.saveDescriptionDraft({ adminId, productId: p.id, itemId: p.externalProductRef, expected: revision, base, text });
  if (!saved) throw fail('DESCRIPTION_DRAFT_CONFLICT', '草稿或商品已变化；请先复制你的修改，再重新打开对比');
  return saved;
}
