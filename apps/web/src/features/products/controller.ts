import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createMockProductsApi, type ProductsApi } from './api';
import type { ProductDetailState, ProductDraftInput, ProductDraftPatch, ProductFilters, ProductSyncResultVM, ProductMutationError, ProductsLoadError, ProductsQueryState, ProductVM, XianyuDetailState } from './types';
import type { ProductPublishFormValues } from './product-publish';
import type { ProductPublishPreviewVM } from './api';
import { yuanToMinor } from './product-publish';

const defaultProductsApi = createMockProductsApi();

// Retain only IDs returned for this page, but never replace a newer row with an older GET.
export function mergeProductRows<T extends Pick<ProductVM, 'id' | 'configVersion'>>(incoming: T[], displayed: T[]): T[] {
  const current = new Map(displayed.map(row => [row.id, row]));
  return incoming.map(row => {
    const previous = current.get(row.id);
    return previous && previous.configVersion > row.configVersion ? previous : row;
  });
}

export function describeProductSync(result: Pick<ProductSyncResultVM, 'createdCount' | 'updatedCount' | 'skippedLocalDraftCount' | 'hasMore' | 'unchangedCount'>): string {
  const summary = `已从闲鱼拉取：新增 ${result.createdCount} 件，更新 ${result.updatedCount} 件，${result.unchangedCount ? `未变化 ${result.unchangedCount} 件，` : ''}跳过本地草稿 ${result.skippedLocalDraftCount} 件。`;
  return result.hasMore ? summary + '本次已达到分页上限，尚有商品未拉取。' : summary;
}

export function toProductsLoadError(error: unknown): ProductsLoadError {
  const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status?: unknown }).status) : undefined;
  const payload = typeof error === 'object' && error && 'payload' in error ? (error as { payload?: unknown }).payload : undefined;
  const payloadError = payload && typeof payload === 'object' && 'error' in payload && (payload as { error?: unknown }).error && typeof (payload as { error?: unknown }).error === 'object'
    ? (payload as { error: { code?: unknown; details?: unknown } }).error
    : undefined;
  const remoteMessage = error instanceof Error ? error.message : '';
  const remoteCode = typeof payloadError?.code === 'string' ? payloadError.code : '';
  const detailCode = payloadError?.details && typeof payloadError.details === 'object' && !Array.isArray(payloadError.details) && typeof (payloadError.details as { errorCode?: unknown }).errorCode === 'string'
    ? String((payloadError.details as { errorCode: string }).errorCode)
    : '';
  const sliderValidation = detailCode === 'ACCOUNT_VALIDATION_REQUIRED' || remoteCode === 'ACCOUNT_VALIDATION_REQUIRED' || /FAIL_SYS_USER_VALIDATE|RGV587|X5SEC|CAPTCHA/i.test(remoteMessage);
  if (sliderValidation) {
    return { code: 'ACCOUNT_REAUTH_REQUIRED', reason: 'SLIDER_VALIDATION', message: '请先在闲鱼商品详情页完成滑块验证，再到账号管理回写验证后的最新完整 Cookie，最后重新同步详情。', retryable: false };
  }
  if (remoteCode === 'ACCOUNT_REAUTH_REQUIRED') {
    return { code: 'ACCOUNT_REAUTH_REQUIRED', reason: 'REAUTH', message: '闲鱼账号登录态已失效，请先到账号管理重新登录后再同步商品详情。', retryable: false };
  }
  if (status === 403) return { code: 'FORBIDDEN', message: '当前管理员没有读取商品的权限。', retryable: false };
  if (status === 404) return { code: 'NOT_FOUND', message: '商品接口暂不可用，请确认后端商品切片已部署。', retryable: false };
  if (error instanceof TypeError) return { code: 'NETWORK_ERROR', message: '商品服务暂时不可用，请检查连接后重试。', retryable: true };
  return { code: 'UNKNOWN', message: error instanceof Error ? error.message : '商品列表加载失败，请重试。', retryable: true };
}

export function toProductsMutationError(error: unknown): ProductMutationError {
  const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status?: unknown }).status) : undefined;
  const payload = typeof error === 'object' && error && 'payload' in error ? (error as { payload?: unknown }).payload : undefined;
  const payloadError = typeof payload === 'object' && payload && 'error' in payload && typeof (payload as { error?: unknown }).error === 'object'
    ? (payload as { error: { code?: unknown; details?: unknown } }).error
    : undefined;
  const code = typeof payloadError?.code === 'string' ? payloadError.code : '';
  const detailCode = payloadError?.details && typeof payloadError.details === 'object' && !Array.isArray(payloadError.details) && typeof (payloadError.details as { errorCode?: unknown }).errorCode === 'string'
    ? String((payloadError.details as { errorCode: string }).errorCode)
    : '';
  if (status === 409 && code === 'ACCOUNT_REAUTH_REQUIRED' && detailCode === 'ACCOUNT_VALIDATION_REQUIRED') return { code: 'ACCOUNT_REAUTH_REQUIRED', reason: 'SLIDER_VALIDATION', message: '请先在闲鱼商品详情页完成滑块验证，再到账号管理回写验证后的最新完整 Cookie，最后重新同步详情。', retryable: false };
  if (status === 409 && code === 'ACCOUNT_REAUTH_REQUIRED') return { code: 'ACCOUNT_REAUTH_REQUIRED', reason: 'REAUTH', message: '闲鱼账号登录态已失效，请先重新登录账号。', retryable: false };
  if (status === 502 || code === 'XIANYU_SYNC_FAILED') return { code: 'SYNC_FAILED', message: '闲鱼商品同步失败，请稍后重试。', retryable: true };
  if (status === 403) return { code: 'FORBIDDEN', message: '当前管理员没有写入商品的权限。', retryable: false };
  if (code === 'PRODUCT_SYNC_SUPERSEDED') return { code: 'SYNC_SUPERSEDED', message: '同步批次已失效，请重新同步闲鱼。', retryable: true };
  if (status === 409 || code === 'PRODUCT_VERSION_CONFLICT') return { code: 'VERSION_CONFLICT', message: '商品已被其他操作更新，请保留本地草稿后重新加载。', retryable: false };
  if (status === 422) return { code: 'VALIDATION_FAILED', message: '商品字段校验失败，请检查输入。', retryable: false };
  if (error instanceof TypeError) return { code: 'NETWORK_ERROR', message: '商品服务暂时不可用，请检查连接后重试。', retryable: true };
  return { code: 'UNKNOWN', message: error instanceof Error ? error.message : '商品保存失败，请重试。', retryable: true };
}

export interface ProductsMutationState {
  phase: 'idle' | 'saving' | 'success' | 'error';
  error: ProductMutationError | null;
}

export interface ProductsController {
  filters: ProductFilters;
  setFilters: (filters: ProductFilters | ((previous: ProductFilters) => ProductFilters)) => void;
  setKeyword: (keyword: string) => void;
  reload: () => Promise<void>;
  refreshOpenProduct: (id: string) => Promise<void>;
  openProduct: (productId: string) => Promise<void>;
  closeProduct: () => void;
  openXianyuDetail: (productId: string) => Promise<void>;
  syncXianyuDetail: (productId: string) => Promise<void>;
  closeXianyuDetail: () => void;
  createDraft: (input: ProductDraftInput) => Promise<ProductVM | null>;
  updateDraft: (productId: string, patch: ProductDraftPatch, configVersion: number) => Promise<ProductVM | null>;
  setAutoReplyEnabled: (product: ProductVM, enabled: boolean) => Promise<void>;
  replyWriteError: string | null;
  updateKnowledgeBase: (product: ProductVM, knowledgeBase: string) => Promise<ProductVM | null>;
  generateKnowledgeBaseFromConversations: (product: ProductVM) => Promise<import('./api').ProductKnowledgeBaseActionVM | null>;
  optimizeKnowledgeBase: (product: ProductVM) => Promise<import('./api').ProductKnowledgeBaseActionVM | null>;
  publishProduct: (values: ProductPublishFormValues) => Promise<boolean>;
  previewProduct: (values: Pick<ProductPublishFormValues, 'accountId' | 'title' | 'description' | 'attachments'>) => Promise<ProductPublishPreviewVM>;
  optimizeDescription: (input: { accountId: string; title: string; description: string }) => Promise<string>;
  syncFromXianyu: (accountId: string, cursor?: string) => Promise<ProductSyncResultVM | null>;
  syncing: boolean;
  syncError: ProductMutationError | null;
  clearMutation: () => void;
  state: ProductsQueryState;
  detail: ProductDetailState;
  xianyuDetail: XianyuDetailState;
  mutation: ProductsMutationState;
}

export function useProductsController(options: { api?: ProductsApi; initialFilters?: ProductFilters } = {}): ProductsController {
  const productsApi = options.api ?? defaultProductsApi;
  const [filters, setFilters] = useState<ProductFilters>({ page: 1, pageSize: 20, sortBy: 'xianyuOrder', sortOrder: 'asc', ...options.initialFilters });
  const [state, setState] = useState<ProductsQueryState>({ phase: 'idle', data: null, error: null });
  const [detail, setDetail] = useState<ProductDetailState>({ phase: 'idle', data: null, error: null });
  const [xianyuDetail, setXianyuDetail] = useState<XianyuDetailState>({ phase: 'idle', data: null, error: null });
  const [mutation, setMutation] = useState<ProductsMutationState>({ phase: 'idle', error: null });
  const [replyWriteError, setReplyWriteError] = useState<string | null>(null);
  const syncInFlight = useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<ProductMutationError | null>(null);
  const requestId = useRef(0);
  const detailRequestId = useRef(0);
  const xianyuDetailRequestId = useRef(0);
  // Mutations may finish after the operator has changed search, sort or page.
  // A retained reload callback must use the currently committed query.
  const listQuery = useRef<{ api: ProductsApi; filters: ProductFilters } | null>(null);

  const reload = useCallback(async () => {
    const query = listQuery.current;
    if (!query) return;
    const currentRequest = ++requestId.current;
    setState((previous) => ({ ...previous, phase: 'loading', listedProductIds: undefined, error: null }));
    try {
      const data = await query.api.list(query.filters);
      if (currentRequest !== requestId.current) return;
      // A concurrent edit can remove the last match on this page. Refetch the
      // last valid page with the same search and sort, rather than hiding pagination.
      const lastPage = Math.max(1, data.totalPages);
      if (!data.items.length && (query.filters.page ?? 1) > lastPage) {
        setFilters(current => current === query.filters ? { ...current, page: lastPage } : current);
        return;
      }
      setState(previous => ({ listedProductIds: data.items.map(row => row.id), phase: data.items.length === 0 ? 'empty' : 'success', data: { ...data, items: mergeProductRows(data.items, previous.data?.items ?? []) }, error: null }));
    } catch (error) {
      if (currentRequest !== requestId.current) return;
      const normalized = toProductsLoadError(error);
      setState({ phase: normalized.code === 'FORBIDDEN' ? 'forbidden' : 'error', data: null, error: normalized });
    }
  }, []);

  useLayoutEffect(() => {
    listQuery.current = { api: productsApi, filters };
    void reload();
    return () => { listQuery.current = null; requestId.current++; };
  }, [productsApi, filters, reload]);

  const openProduct = useCallback(async (productId: string) => {
    const currentRequest = ++detailRequestId.current;
    setDetail({ phase: 'loading', productId, data: null, error: null });
    try {
      const data = await productsApi.getDetail(productId);
      if (currentRequest !== detailRequestId.current) return;
      setDetail({ phase: 'success', productId, data, error: null });
    } catch (error) {
      if (currentRequest !== detailRequestId.current) return;
      const normalized = toProductsLoadError(error);
      setDetail({ phase: normalized.code === 'FORBIDDEN' ? 'forbidden' : 'error', productId, data: null, error: normalized });
    }
  }, [productsApi]);

  // A mutation can finish after the user closed the panel or changed products.
  const refreshOpenProduct = useCallback(async (id: string) => {
    const request = detailRequestId.current;
    const data = await productsApi.getDetail(id);
    if (request === detailRequestId.current) setDetail(current => current.productId === id ? {phase:'success', productId:id, data, error:null} : current);
  }, [productsApi]);
  const closeProduct = useCallback(() => { detailRequestId.current += 1; setDetail({ phase: 'idle', data: null, error: null }); }, []);
  const openXianyuDetail = useCallback(async (productId: string) => {
    const currentRequest = ++xianyuDetailRequestId.current;
    setXianyuDetail({ phase: 'loading', loadingMode: 'read', productId, data: null, error: null });
    try {
      // GET reads the persisted snapshot; the backend only fetches live data when
      // no snapshot exists yet.
      const data = await productsApi.getXianyuDetail(productId);
      if (currentRequest !== xianyuDetailRequestId.current) return;
      setXianyuDetail({ phase: 'success', productId, data, error: null });
    } catch (error) {
      if (currentRequest !== xianyuDetailRequestId.current) return;
      const normalized = toProductsLoadError(error);
      setXianyuDetail({ phase: normalized.code === 'FORBIDDEN' ? 'forbidden' : 'error', productId, data: null, error: normalized });
    }
  }, [productsApi]);
  const syncXianyuDetail = useCallback(async (productId: string) => {
    const currentRequest = ++xianyuDetailRequestId.current;
    setXianyuDetail({ phase: 'loading', loadingMode: 'sync', productId, data: null, error: null });
    try {
      const data = await productsApi.syncXianyuDetail(productId);
      if (currentRequest !== xianyuDetailRequestId.current) return;
      setXianyuDetail({ phase: 'success', productId, data, error: null });
    } catch (error) {
      if (currentRequest !== xianyuDetailRequestId.current) return;
      const normalized = toProductsLoadError(error);
      setXianyuDetail({ phase: normalized.code === 'FORBIDDEN' ? 'forbidden' : 'error', productId, data: null, error: normalized });
    }
  }, [productsApi]);
  const closeXianyuDetail = useCallback(() => { xianyuDetailRequestId.current += 1; setXianyuDetail({ phase: 'idle', data: null, error: null }); }, []);
  const setKeyword = useCallback((keyword: string) => { setFilters((previous) => ({ ...previous, keyword, page: 1 })); }, []);

  const createDraft = useCallback(async (input: ProductDraftInput) => {
    setMutation({ phase: 'saving', error: null });
    try {
      const product = await productsApi.createDraft(input);
      await reload();
      setMutation({ phase: 'success', error: null });
      return product;
    } catch (error) {
      setMutation({ phase: 'error', error: toProductsMutationError(error) });
      return null;
    }
  }, [productsApi, reload]);
  const publishProduct = useCallback(async (values: ProductPublishFormValues) => {
    setMutation({ phase: 'saving', error: null });
    try {
      const result = await productsApi.publishProduct({
        sourceProductId:values.sourceProductId,
        accountId: values.accountId.trim(),
        title: values.title.trim(),
        description: values.description.trim(),
        categoryCode: values.categoryCode.trim() || undefined,
        priceMinor: yuanToMinor(values.priceYuan) ?? 0,
        originalPriceMinor: yuanToMinor(values.originalPriceYuan),
        postageMode: values.postageMode,
        postageMinor: values.postageMode === 'fixed' ? yuanToMinor(values.postageYuan) : undefined,
        location: values.location.trim() || undefined,
        specOverrides: values.specOverrides,
        attachments: values.attachments,
      });
      await reload();
      setMutation({ phase: 'success', error: null });
      return Boolean(result.product.externalProductRef || result.itemId);
    } catch (error) {
      setMutation({ phase: 'error', error: toProductsMutationError(error) });
      return false;
    }
  }, [productsApi, reload]);
  const previewProduct = useCallback(async (values: Pick<ProductPublishFormValues, 'accountId' | 'title' | 'description' | 'attachments'>) => productsApi.previewProduct({ accountId: values.accountId.trim(), title: values.title.trim(), description: values.description.trim(), attachments: values.attachments }), [productsApi]);
  const optimizeDescription = useCallback(async (input: { accountId: string; title: string; description: string }) => {
    const result = await productsApi.optimizeDescription(input);
    return result.description;
  }, [productsApi]);

  const updateDraft = useCallback(async (productId: string, patch: ProductDraftPatch, configVersion: number) => {
    setMutation({ phase: 'saving', error: null });
    try {
      const product = await productsApi.updateDraft(productId, patch, { configVersion });
      await reload();
      setMutation({ phase: 'success', error: null });
      setDetail({ phase: 'success', productId, data: product, error: null });
      return product;
    } catch (error) {
      const normalized = toProductsMutationError(error);
      if (normalized.code === 'VERSION_CONFLICT') {
        try { normalized.conflict = { server: await productsApi.getDetail(productId), local: patch }; } catch { normalized.conflict = { local: patch }; }
      }
      setMutation({ phase: 'error', error: normalized });
      return null;
    }
  }, [productsApi, reload]);
  // Apply a single product read/write receipt without invalidating unrelated rows
  // or resurrecting a product that is no longer in the current search.
  const applyProductSnapshot = useCallback((saved: ProductVM) => {
    setState(current => current.data ? {
      ...current, data: { ...current.data, items: current.data.items.map(row =>
        row.id === saved.id && row.configVersion <= saved.configVersion ? saved : row) },
    } : current);
    setDetail(current => current.data?.id === saved.id && current.data.configVersion <= saved.configVersion ? { ...current, data: saved } : current);
  }, []);
  const setAutoReplyEnabled = useCallback(async (product: ProductVM, enabled: boolean) => {
    setReplyWriteError(null);
    try {
      const saved = await productsApi.setAutoReplyEnabled(product.id, { accountId: product.accountId, configVersion: product.configVersion, enabled });
      applyProductSnapshot(saved);
    } catch (error) {
      const failure = toProductsMutationError(error);
      let message = failure.message;
      if (failure.code === 'VERSION_CONFLICT') {
        try {
          const latest = await productsApi.getDetail(product.id);
          applyProductSnapshot(latest);
          message = '商品已被更新，已重新读取当前状态，请核对开关。';
        } catch {
          message = '商品已被更新，读取最新状态失败，请刷新列表后重试。';
        }
      }
      setReplyWriteError(`「${product.title}」自动回复未保存：${message}`);
    }
  }, [productsApi, applyProductSnapshot]);
  const updateKnowledgeBase = useCallback(async (product: NonNullable<ProductDetailState['data']>, knowledgeBase: string) => {
    setMutation({ phase: 'saving', error: null });
    try {
      const updated = await productsApi.updateKnowledgeBase(product.id, {
        accountId: product.accountId,
        knowledgeBase: knowledgeBase.trim() || null,
        configVersion: product.configVersion,
      });
      await reload();
      setMutation({ phase: 'success', error: null });
      return updated;
    } catch (error) {
      const normalized = toProductsMutationError(error);
      if (normalized.code === 'VERSION_CONFLICT') {
        try {
          const server = await productsApi.getDetail(product.id);
          normalized.conflict = { server, local: { knowledgeBase } };
          applyProductSnapshot(server);
        } catch { normalized.conflict = { local: { knowledgeBase } }; }
      }
      setMutation({ phase: 'error', error: normalized });
      return null;
    }
  }, [productsApi, reload, applyProductSnapshot]);
  const generateKnowledgeBaseFromConversations = useCallback(async (product: ProductVM) => {
    setMutation({ phase: 'saving', error: null });
    try {
      const result = await productsApi.generateKnowledgeBaseFromConversations(product.id, { accountId: product.accountId, configVersion: product.configVersion });
      await reload();
      setMutation({ phase: 'success', error: null });
      return result;
    } catch (error) {
      const normalized = toProductsMutationError(error);
      if (normalized.code === 'VERSION_CONFLICT') {
        try { normalized.conflict = { server: await productsApi.getDetail(product.id), local: { knowledgeBase: product.knowledgeBase ?? '' } }; } catch { normalized.conflict = { local: { knowledgeBase: product.knowledgeBase ?? '' } }; }
      }
      setMutation({ phase: 'error', error: normalized });
      return null;
    }
  }, [productsApi, reload]);
  const optimizeKnowledgeBase = useCallback(async (product: ProductVM) => {
    setMutation({ phase: 'saving', error: null });
    try {
      const result = await productsApi.optimizeKnowledgeBase(product.id, { accountId: product.accountId, configVersion: product.configVersion });
      await reload();
      setMutation({ phase: 'success', error: null });
      return result;
    } catch (error) {
      const normalized = toProductsMutationError(error);
      if (normalized.code === 'VERSION_CONFLICT') {
        try { normalized.conflict = { server: await productsApi.getDetail(product.id), local: { knowledgeBase: product.knowledgeBase ?? '' } }; } catch { normalized.conflict = { local: { knowledgeBase: product.knowledgeBase ?? '' } }; }
      }
      setMutation({ phase: 'error', error: normalized });
      return null;
    }
  }, [productsApi, reload]);
  const syncFromXianyu = useCallback(async (accountId: string, cursor?: string) => {
    if (syncInFlight.current) return null;
    syncInFlight.current = true;
    setSyncing(true);
    setSyncError(null);
    try {
      const result = await productsApi.syncFromXianyu(accountId, { cursor });
      await reload();
      return result;
    } catch (error) {
      setSyncError(toProductsMutationError(error));
      return null;
    } finally {
      syncInFlight.current = false;
      setSyncing(false);
    }
  }, [productsApi, reload]);
  const clearMutation = useCallback(() => setMutation({ phase: 'idle', error: null }), []);

  return { filters, setFilters, setKeyword, reload, refreshOpenProduct, openProduct, closeProduct, openXianyuDetail, syncXianyuDetail, closeXianyuDetail, createDraft, updateDraft, setAutoReplyEnabled, replyWriteError, updateKnowledgeBase, generateKnowledgeBaseFromConversations, optimizeKnowledgeBase, publishProduct, previewProduct, optimizeDescription, syncFromXianyu, syncing, syncError, clearMutation, state, detail, xianyuDetail, mutation };
}
