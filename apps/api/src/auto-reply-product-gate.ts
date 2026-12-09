import type { Store } from './domain.js';

export const PRODUCT_AUTO_REPLY_DISABLED = 'PRODUCT_AUTO_REPLY_DISABLED';

/** Never infer a muted listing from a title, recommendation or buyer nickname. */
export async function isReplyDisabledForProduct(store: Store, adminId: string, accountId: string, ...candidates: Array<string | undefined>): Promise<boolean> {
  const refs = [...new Set(candidates.map(ref => ref?.trim()).filter((ref): ref is string => Boolean(ref)))];
  for (const ref of refs) {
    if (!await store.isProductAutoReplyEnabled(adminId, accountId, ref)) return true;
  }
  return false;
}
