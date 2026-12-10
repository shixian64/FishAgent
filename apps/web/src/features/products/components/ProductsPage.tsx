import { AccountContextState } from '../../../app/AccountContextState';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { AccountsApi } from '../../accounts/api';
import { useAccountContext } from '../../../app/account-context';
import { createMockProductsApi, type ProductsApi } from '../api';
import { resolveRuntimeApi } from '../../../api/runtime';
import { describeProductSync, useProductsController } from '../controller';
import { ListingDescriptionEditor } from './ListingDescriptionEditor';
import type { ProductVM } from '../types';
import { ListingActions } from './ListingActions';
import { ProductDetailPanel } from './ProductDetailPanel';
import { ProductDrawer } from './ProductDrawer';
import { ProductListStateView } from './ProductStateView';
import { ProductTable } from './ProductTable';
import { ProductToolbar } from './ProductToolbar';
import { ProductKnowledgeBaseModal } from './ProductKnowledgeBaseModal';
import { XianyuDetailDrawer } from './XianyuDetailDrawer';
import { buildAccountsReauthorizePath } from '../../accounts/reauthorize-intent';
import { createMockProductAutomationApi, type ProductAutomationApi } from '../../product-automation/api';
import { useProductAutomationController } from '../../product-automation/controller';
import { AutomationDrawer } from '../../product-automation/components/AutomationDrawer';
import { BatchAutomationDialog } from '../../product-automation/components/BatchAutomationDialog';
import type { ProductAutomationConfig } from '../../product-automation/types';
import { Toast } from '../../../shared/ui/Toast';
import './products.css';
import '../../coupons/components/coupons.css';
import '../../product-automation/product-automation.css';

const EMPTY_PRODUCTS: NonNullable<ReturnType<typeof useProductsController>['state']['data']>['items'] = [];

type AutomationSummary = { label: string; detail: string; tone: 'ok' | 'warn' | 'muted' };

export interface ProductsPageProps { api?: ProductsApi; accountsApi?: AccountsApi; automationApi?: ProductAutomationApi; }

export function ProductsPage(props: ProductsPageProps) {
  const { currentAccountId, accountsLoading, accountsError } = useAccountContext();
  if (accountsLoading || accountsError || !currentAccountId) return <AccountContextState />;
  return <AccountProductsPage key={currentAccountId} {...props} accountId={currentAccountId} />;
}

function AccountProductsPage({ api: providedApi, automationApi: providedAutomationApi, accountId }: ProductsPageProps & { accountId: string }) {
  const api = useMemo(() => resolveRuntimeApi(providedApi, createMockProductsApi, 'PRODUCTS_API_NOT_PROVIDED'), [providedApi]);
  const automationApi = useMemo(() => resolveRuntimeApi(providedAutomationApi, createMockProductAutomationApi, 'PRODUCT_AUTOMATION_API_NOT_PROVIDED'), [providedAutomationApi]);
  const { currentAccount, accountsLoading, accountsError } = useAccountContext();
  const currentAccountId = accountId;
  const scopedAccountId = accountId;
  const controller = useProductsController({ api, initialFilters: { accountId: scopedAccountId, sortBy: 'xianyuOrder', sortOrder: 'asc' } });
  const [listingEditor, setListingEditor] = useState<ProductVM | null>(null);
  const [drawer, setDrawer] = useState<{ mode: 'create' | 'edit'; product?: NonNullable<typeof controller.detail.data> } | null>(null);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [automationProductId, setAutomationProductId] = useState<string | undefined>();
  const [knowledgeBaseProductId, setKnowledgeBaseProductId] = useState<string | undefined>();
  const [automationDrafts, setAutomationDrafts] = useState<Record<string, ProductAutomationConfig>>({});
  const [batchOpen, setBatchOpen] = useState(false);
  const [automationNotice, setAutomationNotice] = useState<string | null>(null);
  const [automationErrorToast, setAutomationErrorToast] = useState<string | null>(null);
  const [syncCursor, setSyncCursor] = useState<string>();
  const [syncToast, setSyncToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);
  const [automationSummaries, setAutomationSummaries] = useState<Record<string, AutomationSummary>>({});
  const { setFilters } = controller;
  const automationController = useProductAutomationController({ api: automationApi, accountId: currentAccountId ?? undefined, productId: automationProductId });

  useEffect(() => {
    if (!controller.syncError) return;
    if (controller.syncError.code === 'SYNC_SUPERSEDED') setSyncCursor(undefined);
    setSyncToast({ message: controller.syncError.message, tone: 'error' });
  }, [controller.syncError]);

  useEffect(() => {
    if (!syncToast) return;
    const timeout = window.setTimeout(() => setSyncToast(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [syncToast]);

  useEffect(() => {
    if (!automationController.error) {
      setAutomationErrorToast(null);
      return;
    }
    setAutomationErrorToast(automationController.error);
    const timeout = window.setTimeout(() => setAutomationErrorToast(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [automationController.error]);

  useEffect(() => {
    setFilters((previous) => previous.accountId === scopedAccountId ? previous : { ...previous, accountId: scopedAccountId, page: 1 });
    setDrawer(null);
    setAutomationProductId(undefined);
    setKnowledgeBaseProductId(undefined);
    setAutomationDrafts({});
    setSelectedProductIds([]);
  }, [scopedAccountId, setFilters]);

  const products = controller.state.data?.items ?? EMPTY_PRODUCTS;
  const pageData = controller.state.data;
  // Selection belongs to one list view, not the whole account. Changing the
  // query must not leave invisible targets behind (even if rows overlap).
  useLayoutEffect(() => {
    setSelectedProductIds(previous => previous.length ? [] : previous);
    setBatchOpen(false);
  }, [controller.filters]);

  useLayoutEffect(() => {
    if (controller.state.phase === 'loading' || !selectedProductIds.length) return;
    const visible = new Set(products.map(product => product.id));
    const kept = selectedProductIds.filter(id => visible.has(id));
    if (kept.length !== selectedProductIds.length) {
      setSelectedProductIds(kept);
      // Never silently shrink the target set of an already-open confirmation.
      setBatchOpen(false);
    }
  }, [controller.state.phase, products, selectedProductIds]);
  const contextMissing = !accountsLoading && !accountsError && !currentAccountId;

  const hasCatalogFilters = Boolean(controller.filters.keyword?.trim() || (controller.filters.status && controller.filters.status !== 'all'));
  const listedIds = controller.state.listedProductIds;
  useEffect(() => {
    let cancelled = false;
    let next = 0;
    setAutomationSummaries({});
    if (!listedIds?.length) return;
    const ids = listedIds;
    async function loadNext() {
      while (!cancelled && next < ids.length) {
        const id = ids[next++];
        if (id === undefined) return;
        let summary: AutomationSummary;
        try {
          const config = await automationApi.getConfig(id);
          const enabled = [config.delivery, config.reprice, config.gift, config.review].filter((rule) => rule.enabled).length;
          const detail = enabled ? `${config.delivery.enabled ? '发货 ✓' : '发货 —'}　${config.reprice.enabled ? '改价 ✓' : '改价 —'}　${config.gift.enabled ? '赠品 ✓' : '赠品 —'}　${config.review.enabled ? `求评 ${config.review.reviewInitialMinutes ?? 72 * 60}分钟/${config.review.reviewMaxCount ?? 1}次` : '求评 —'}` : '';
          summary = { label: enabled ? `${enabled}/4 已启用` : '未配置', detail, tone: enabled ? 'ok' : 'muted' };
        } catch {
          summary = { label: '读取失败', detail: '自动化配置暂不可用', tone: 'warn' };
        }
        if (!cancelled) setAutomationSummaries(previous => ({ ...previous, [id]: summary }));
      }
    }
    // Keep the catalog interactive and publish each result without waiting for the slowest row.
    for (let i = 0; i < Math.min(4, ids.length); i++) void loadNext();
    return () => { cancelled = true; };
  }, [automationApi, listedIds]);

  const closeSecondaryOverlays = () => {
    setDrawer(null);
    setAutomationProductId(undefined);
    setKnowledgeBaseProductId(undefined);
    setBatchOpen(false);
  };
  const openProduct = (productId: string) => {
    closeSecondaryOverlays();
    controller.closeXianyuDetail();
    void controller.openProduct(productId);
  };
  const openXianyuDetail = (productId: string) => {
    closeSecondaryOverlays();
    controller.closeProduct();
    void controller.openXianyuDetail(productId);
  };
  const openKnowledgeBase = (productId: string) => {
    closeSecondaryOverlays();
    controller.closeProduct();
    controller.closeXianyuDetail();
    controller.clearMutation();
    setKnowledgeBaseProductId(productId);
  };
  const openProductEditor = (nextDrawer: { mode: 'create' | 'edit'; product?: NonNullable<typeof controller.detail.data> }) => {
    closeSecondaryOverlays();
    controller.closeProduct();
    controller.closeXianyuDetail();
    controller.clearMutation();
    setDrawer(nextDrawer);
  };
  const openAutomation = (productId: string) => {
    closeSecondaryOverlays();
    controller.closeProduct();
    controller.closeXianyuDetail();
    setAutomationProductId(productId);
  };
  const openBatchAutomation = () => {
    closeSecondaryOverlays();
    controller.closeProduct();
    controller.closeXianyuDetail();
    setBatchOpen(true);
  };

  return (
    <section className="page-stack products-domain" data-products-domain>
      <article className="card panel products-panel">
        <ProductToolbar currentAccount={currentAccount} contextLoading={accountsLoading} contextError={accountsError} contextMissing={contextMissing} filters={controller.filters} phase={controller.state.phase} continuing={Boolean(syncCursor)} syncing={controller.syncing} selectedCount={controller.state.phase === 'success' ? selectedProductIds.length : 0} onKeywordChange={controller.setKeyword} onStatusChange={(status) => controller.setFilters((previous) => ({ ...previous, status, page: 1 }))} onRefresh={controller.reload} onSync={async () => {
          if (!currentAccountId) return;
          setSyncToast(null);
          const result = await controller.syncFromXianyu(currentAccountId, syncCursor);
          if (result) {
            setSyncCursor(result.hasMore ? result.nextCursor : undefined);
            setSyncToast({ message: describeProductSync(result), tone: 'success' });
          }
        }} onCreate={() => { if (!currentAccountId) return; openProductEditor({ mode: 'create' }); }} onChooseAccount={() => { window.history.pushState({}, '', buildAccountsReauthorizePath()); window.dispatchEvent(new PopStateEvent('popstate')); }} onBatchConfigure={openBatchAutomation} />
        {controller.syncError && <div className="products-inline-error" role="alert">商品同步失败：{controller.syncError.message}</div>}
        {controller.replyWriteError && <div className="products-inline-error" role="alert">{controller.replyWriteError}</div>}
        {controller.mutation.error && <div className="products-inline-error" role="alert">{controller.mutation.error.message}</div>}
        {controller.state.phase === 'success' && pageData && <ProductTable onSetAutoReply={controller.setAutoReplyEnabled} products={products} page={pageData.page} totalPages={pageData.totalPages} total={pageData.total} sortBy={controller.filters.sortBy ?? 'xianyuOrder'} sortOrder={controller.filters.sortOrder ?? 'asc'} onSortChange={(sortBy, sortOrder) => controller.setFilters((previous) => ({ ...previous, sortBy, sortOrder, page: 1 }))} onPageChange={(page) => controller.setFilters((previous) => ({ ...previous, page }))} onOpen={openProduct} onOpenXianyuDetail={openXianyuDetail} onOpenKnowledgeBase={openKnowledgeBase} selectedIds={selectedProductIds} onToggleSelected={(productId) => setSelectedProductIds((previous) => previous.includes(productId) ? previous.filter((id) => id !== productId) : [...previous, productId])} onToggleAll={(checked) => setSelectedProductIds(checked ? products.map((product) => product.id) : [])} onOpenAutomation={(productId) => { setAutomationNotice(null); openAutomation(productId); }} automationSummary={(product) => automationSummaries[product.id] ?? { label: '读取中...', detail: '正在读取规则', tone: 'muted' }} />}
        <ProductListStateView phase={controller.state.phase} error={controller.state.error} onRetry={controller.reload} accountSelectionRequired={contextMissing}
          onClearFilters={hasCatalogFilters ? () => setFilters(current => ({ ...current, keyword: '', status: 'all', page: 1 })) : undefined} />
      </article>
      {listingEditor && api.listingDescription && <ListingDescriptionEditor key={listingEditor.id} product={listingEditor} api={api.listingDescription} onClose={() => setListingEditor(null)} />}
      <ProductDetailPanel listingActions={controller.detail.data && api.deleteListing && <ListingActions key={controller.detail.data.id} product={controller.detail.data} remove={api.deleteListing} preview={api.deletePreview} reconcile={api.reconcileDeletion}
        onCopy={() => { const product = controller.detail.data; if (product) openProductEditor({mode:'create', product}); }}
        refresh={async () => { const id = controller.detail.productId; await controller.reload(); if (id) await controller.refreshOpenProduct(id); }} />} onListingDescription={api.listingDescription ? product => { controller.closeProduct(); setListingEditor(product); } : undefined} state={controller.detail} onClose={controller.closeProduct} onRetry={() => controller.detail.productId && controller.openProduct(controller.detail.productId)} onEdit={(product) => { controller.closeProduct(); openProductEditor({ mode: 'edit', product }); }} />
      {knowledgeBaseProductId && products.find((product) => product.id === knowledgeBaseProductId) && <ProductKnowledgeBaseModal key={knowledgeBaseProductId} product={products.find((product) => product.id === knowledgeBaseProductId)!} saving={controller.mutation.phase === 'saving'} error={controller.mutation.error} onClose={() => { setKnowledgeBaseProductId(undefined); controller.clearMutation(); }} onSave={async (knowledgeBase) => Boolean(await controller.updateKnowledgeBase(products.find((product) => product.id === knowledgeBaseProductId)!, knowledgeBase))} onGenerateFromConversations={(product) => controller.generateKnowledgeBaseFromConversations(product)} onOptimizeKnowledgeBase={(product) => controller.optimizeKnowledgeBase(product)} />}
      <XianyuDetailDrawer state={controller.xianyuDetail} onClose={controller.closeXianyuDetail} onRetry={() => controller.xianyuDetail.productId && controller.openXianyuDetail(controller.xianyuDetail.productId)} onSync={() => controller.xianyuDetail.productId && controller.syncXianyuDetail(controller.xianyuDetail.productId)} onChooseAccount={() => { window.history.pushState({}, '', buildAccountsReauthorizePath(currentAccountId)); window.dispatchEvent(new PopStateEvent('popstate')); }} />
      {drawer && <ProductDrawer lookupSource={api.getDetail} reconcileRepublish={api.reconcileRepublish} mode={drawer.mode} accountId={currentAccountId} product={drawer.product} error={controller.mutation.error} saving={controller.mutation.phase === 'saving'} onClose={() => setDrawer(null)} onCreate={async (values) => Boolean(await controller.createDraft(values))} onUpdate={async (productId, patch, configVersion) => Boolean(await controller.updateDraft(productId, patch, configVersion))} onPublish={controller.publishProduct} previewProduct={controller.previewProduct} optimizeDescription={async (input) => controller.optimizeDescription({ accountId: currentAccountId ?? '', ...input })} />}
      {automationNotice && <Toast message={automationNotice} tone="success" onDismiss={() => setAutomationNotice(null)} />}
      {automationErrorToast && <Toast message={automationErrorToast} tone="error" onDismiss={() => setAutomationErrorToast(null)} />}
      {syncToast && <Toast message={syncToast.message} tone={syncToast.tone} onDismiss={() => setSyncToast(null)} />}
      <AutomationDrawer open={Boolean(automationProductId)} product={products.find((product) => product.id === automationProductId) ?? null} accountLabel={currentAccount?.displayName ?? '当前账号'} config={automationController.config} coupons={automationController.coupons} loadPhase={automationController.loadPhase} savePhase={automationController.savePhase} error={automationController.error} draft={automationProductId ? automationDrafts[`${currentAccountId ?? 'unknown'}:${automationProductId}`] ?? null : null} onClose={(draft) => { if (automationProductId && draft) setAutomationDrafts((previous) => ({ ...previous, [`${currentAccountId ?? 'unknown'}:${automationProductId}`]: draft })); setAutomationProductId(undefined); }} onSave={async (input) => { const result = await automationController.save(input); if (result) { await controller.reload(); if (automationProductId) setAutomationDrafts((previous) => { const next = { ...previous }; delete next[`${currentAccountId ?? 'unknown'}:${automationProductId}`]; return next; }); setAutomationNotice('商品自动化配置已保存'); setAutomationProductId(undefined); } return result; }} />
      <BatchAutomationDialog open={batchOpen} productIds={selectedProductIds} products={products} error={automationController.error} onCancel={() => setBatchOpen(false)} onSave={async (input) => { const result = await automationController.saveBatch(input); if (result) { setAutomationNotice(`已保存 ${result.updatedCount} 件商品的自动化规则`); setBatchOpen(false); setSelectedProductIds([]); await controller.reload(); } return result; }} />
      {accountsError && <div className="products-inline-error" role="alert">账号上下文加载失败：{accountsError}</div>}
    </section>
  );
}
