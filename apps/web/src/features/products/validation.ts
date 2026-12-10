import type { ProductDraftInput, ProductDraftPatch, ProductPublishImageMeta } from './types';
import { yuanToMinor } from './product-publish';

export type ProductFormValues = {
  sourceProductId?: string;
  accountId: string;
  title: string;
  description: string;
  categoryCode: string;
  priceMinor: string;
  priceYuan?: string;
  originalPriceYuan?: string;
  postageMode?: 'free' | 'distance' | 'fixed' | 'none' | 'seller' | 'buyer';
  postageYuan?: string;
  location?: string;
  publishImages?: ProductPublishImageMeta[];
};

export type ProductFormErrors = Partial<Record<keyof ProductFormValues, string>>;

export function validateProductForm(values: ProductFormValues): ProductFormErrors {
  const errors: ProductFormErrors = {};
  if (!values.accountId.trim()) errors.accountId = '缺少账号上下文，请先在 URL 中指定 accountId。';
  if (!values.title.trim()) errors.title = '商品标题不能为空。';
  if (values.title.trim().length > 200) errors.title = '商品标题不能超过 200 个字符。';
  if (values.description.length > 5000) errors.description = '商品描述不能超过 5000 个字符。';
  if (values.categoryCode.length > 64) errors.categoryCode = '分类编码不能超过 64 个字符。';
  if (values.priceYuan !== undefined) {
    if (values.priceYuan.trim() && yuanToMinor(values.priceYuan) === undefined) errors.priceYuan = '请填写有效售价，最多保留 2 位小数。';
    if (values.originalPriceYuan?.trim() && yuanToMinor(values.originalPriceYuan) === undefined) errors.originalPriceYuan = '请填写有效原价，最多保留 2 位小数。';
    if (values.postageMode === 'fixed' || values.postageMode === 'buyer') {
      if (!values.postageYuan?.trim()) errors.postageYuan = '一口价模式必须填写邮费。';
      else if (yuanToMinor(values.postageYuan) === undefined) errors.postageYuan = '请填写有效邮费，最多保留 2 位小数。';
    }
  } else if (values.priceMinor.trim() && (!/^\d+$/.test(values.priceMinor.trim()) || Number(values.priceMinor) < 0)) errors.priceMinor = '价格必须是非负整数（单位：分）。';
  return errors;
}

function publishMeta(values: ProductFormValues) {
  if (values.priceYuan === undefined && values.originalPriceYuan === undefined && values.postageMode === undefined && values.postageYuan === undefined && values.location === undefined && values.publishImages === undefined) return undefined;
  return {
    ...(values.sourceProductId ? {sourceProductId:values.sourceProductId} : {}),
    originalPriceMinor: yuanToMinor(values.originalPriceYuan),
    postageMode: values.postageMode ?? 'free',
    postageMinor: values.postageMode === 'fixed' || values.postageMode === 'buyer' ? yuanToMinor(values.postageYuan) : undefined,
    location: values.location?.trim() || undefined,
    images: values.publishImages ?? [],
  };
}

export function toDraftInput(values: ProductFormValues): ProductDraftInput {
  const legacyPriceMinor = values.priceYuan !== undefined ? yuanToMinor(values.priceYuan) : (values.priceMinor.trim() ? Number(values.priceMinor.trim()) : undefined);
  const meta = publishMeta(values);
  return {
    accountId: values.accountId.trim(),
    title: values.title.trim(),
    description: values.description.trim() || undefined,
    categoryCode: values.categoryCode.trim() || undefined,
    priceMinor: legacyPriceMinor,
    ...(meta ? { publishMeta: meta } : {}),
  };
}

export function toDraftPatch(values: ProductFormValues): ProductDraftPatch {
  const legacyPriceMinor = values.priceYuan !== undefined ? yuanToMinor(values.priceYuan) : (values.priceMinor.trim() ? Number(values.priceMinor.trim()) : undefined);
  const meta = publishMeta(values);
  return {
    title: values.title.trim(),
    description: values.description.trim(),
    categoryCode: values.categoryCode.trim(),
    priceMinor: legacyPriceMinor,
    ...(meta ? { publishMeta: meta } : {}),
  };
}

