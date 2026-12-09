import { isDeepStrictEqual } from 'node:util';
import type { ProductRecord, XianyuProductItem } from './domain.js';
import { readAutoReplyProductDescription } from './auto-reply-product-metrics.js';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Never treat polling metadata, rank or a raw payload digest as a local config change.
export function projectListing(item: XianyuProductItem, existing?: ProductRecord) {
  const prev = record(existing?.attributes.xianyu);
  const incoming = record(item.attributes?.xianyu);
  const refs = [...new Set([...(Array.isArray(prev.externalProductRefs) ? prev.externalProductRefs : []), item.externalProductRef, ...(item.externalProductRefs ?? [])].map(String).map(s => s.trim()).filter(Boolean))];
  const attributes = JSON.parse(JSON.stringify({ ...existing?.attributes, ...item.attributes, xianyu: {
    ...prev, ...incoming, detailUrl: item.detailUrl, externalStatus: item.externalStatus, imageUrls: item.imageUrls,
    externalProductRefs: refs, ...(item.xianyuUpdatedAt ? { updatedAt: item.xianyuUpdatedAt } : {}),
    ...(prev.detail !== undefined ? { detail: prev.detail } : {}),
  } })) as Record<string, unknown>;
  return { externalProductRef: item.externalProductRef, title: item.title,
    description: item.description?.trim() || readAutoReplyProductDescription(attributes, existing?.description),
    categoryCode: item.categoryCode, attributes, priceMinor: item.priceMinor,
    source: 'xianyu' as const, status: 'published' as const };
}
export function listingChanged(prev: ProductRecord, incoming: ReturnType<typeof projectListing>): boolean {
  // The remote update time is observational, not a user-editable field.
  const stableAttrs = (attrs: Record<string, unknown>) => {
    const { updatedAt: _, ...xianyu } = record(attrs.xianyu);
    return { ...attrs, xianyu };
  };
  const keys = Object.keys(incoming) as Array<keyof typeof incoming>;
  return keys.some(k => k === 'attributes' ? !isDeepStrictEqual(stableAttrs(prev.attributes), stableAttrs(incoming.attributes)) : prev[k] !== incoming[k]);
}
