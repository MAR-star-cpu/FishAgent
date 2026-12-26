import { AccountContextState } from '../../../app/AccountContextState';
import { useEffect, useMemo, useState } from 'react';
import type { AccountsApi } from '../../accounts/api';
import { useAccountContext } from '../../../app/account-context';
import { createMockProductsApi, type ProductsApi } from '../api';
import { resolveRuntimeApi } from '../../../api/runtime';
import { useProductsController } from '../controller';
import { ProductDetailPanel } from './ProductDetailPanel';
import { ProductDrawer } from './ProductDrawer';
import { ProductListStateView } from './ProductStateView';
import { ProductTable } from './ProductTable';
import { ProductToolbar } from './ProductToolbar';
import { ProductKnowledgeBaseModal } from './ProductKnowledgeBaseModal';
import { XianyuDetailDrawer } from './XianyuDetailDrawer';
import { buildAccountsReauthorizePath } from '../../accounts/reauthorize-intent';
import { createMockProductAutomationApi, type ProductAutomationApi } from '../../product-automation/api';
import { createMockAutoListingApi, type AutoListingApi } from '../auto-listing/api';
import { AutoListingWizard } from '../auto-listing/AutoListingWizard';
import { useProductAutomationController } from '../../product-automation/controller';
import { AutomationDrawer } from '../../product-automation/components/AutomationDrawer';
import { BatchAutomationDialog } from '../../product-automation/components/BatchAutomationDialog';
import type { ProductAutomationConfig } from '../../product-automation/types';
import type { ProductVM } from '../types';
import { Toast } from '../../../shared/ui/Toast';
import { useErrorToast } from '../../../shared/ui/useErrorToast';
import './products.css';
import '../../coupons/components/coupons.css';
import '../../product-automation/product-automation.css';

export interface ProductsPageProps { api?: ProductsApi; accountsApi?: AccountsApi; automationApi?: ProductAutomationApi; autoListingApi?: AutoListingApi; }

export function ProductsPage(props: ProductsPageProps) {
  const { currentAccountId, accountsLoading, accountsError } = useAccountContext();
  if (accountsLoading || accountsError || !currentAccountId) return <AccountContextState />;
  return <AccountProductsPage key={currentAccountId} {...props} accountId={currentAccountId} />;
}

function AccountProductsPage({ api: providedApi, automationApi: providedAutomationApi, autoListingApi: providedAutoListingApi, accountId }: ProductsPageProps & { accountId: string }) {
  const api = useMemo(() => resolveRuntimeApi(providedApi, createMockProductsApi, 'PRODUCTS_API_NOT_PROVIDED'), [providedApi]);
  const automationApi = useMemo(() => resolveRuntimeApi(providedAutomationApi, createMockProductAutomationApi, 'PRODUCT_AUTOMATION_API_NOT_PROVIDED'), [providedAutomationApi]);
  const autoListingApi = useMemo(() => resolveRuntimeApi(providedAutoListingApi, createMockAutoListingApi, 'AUTO_LISTING_API_NOT_PROVIDED'), [providedAutoListingApi]);
  const { currentAccount, accountsLoading, accountsError } = useAccountContext();
  const currentAccountId = accountId;
  const scopedAccountId = accountId;
  const controller = useProductsController({ api, initialFilters: { accountId: scopedAccountId, sortBy: 'xianyuOrder', sortOrder: 'asc' } });
  const [drawer, setDrawer] = useState<{ mode: 'create' | 'edit'; product?: NonNullable<typeof controller.detail.data> } | null>(null);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [automationProductId, setAutomationProductId] = useState<string | undefined>();
  const [knowledgeBaseProductId, setKnowledgeBaseProductId] = useState<string | undefined>();
  const [automationDrafts, setAutomationDrafts] = useState<Record<string, ProductAutomationConfig>>({});
  const [batchOpen, setBatchOpen] = useState(false);
  const [automationNotice, setAutomationNotice] = useState<string | null>(null);
  const [automationErrorToast, setAutomationErrorToast] = useState<string | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);
  const [autoReplyPendingId, setAutoReplyPendingId] = useState<string | undefined>();
  const [recycleBin, setRecycleBin] = useState(false);
  const [autoListingOpen, setAutoListingOpen] = useState(false);
  const [managePendingId, setManagePendingId] = useState<string | undefined>();
  const [manageNotice, setManageNotice] = useState<string | null>(null);
  const [automationSummaries, setAutomationSummaries] = useState<Record<string, { label: string; detail: string; tone: 'ok' | 'warn' | 'muted' }>>({});
  useErrorToast(controller.mutation.error?.message ?? null, `products-mutation-${accountId}`);
  const { setFilters } = controller;
  const automationController = useProductAutomationController({ api: automationApi, accountId: currentAccountId ?? undefined, productId: automationProductId });

  useEffect(() => {
    if (!controller.syncError) return;
    setSyncToast(controller.syncError.message);
    const timeout = window.setTimeout(() => setSyncToast(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [controller.syncError]);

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

  const products = useMemo(() => recycleBin ? controller.deleted.data?.items ?? [] : controller.state.data?.items ?? [], [recycleBin, controller.deleted.data?.items, controller.state.data?.items]);
  const pageData = recycleBin ? controller.deleted.data : controller.state.data;
  const listPhase = recycleBin ? controller.deleted.phase : controller.state.phase;
  const listError = recycleBin ? controller.deleted.error : controller.state.error;
  const contextMissing = !accountsLoading && !accountsError && !currentAccountId;

  const openRecycleBin = () => {
    setRecycleBin(true);
    closeSecondaryOverlays();
    controller.closeProduct();
    controller.closeXianyuDetail();
    void controller.loadDeleted();
  };
  const exitRecycleBin = () => {
    setRecycleBin(false);
    void controller.reload();
  };
  const runManageAction = (product: ProductVM, action: 'archive' | 'delete' | 'restore' | 'restoreDeleted') => {
    setManagePendingId(product.id);
    const done = (ok: boolean, notice: string) => {
      setManagePendingId((current) => current === product.id ? undefined : current);
      if (ok) {
        setManageNotice(notice);
        window.setTimeout(() => setManageNotice(null), 5000);
      }
    };
    if (action === 'archive') void controller.archiveProduct(product).then((updated) => done(Boolean(updated), `已归档「${product.title}」，可在“已归档”筛选里恢复。`));
    else if (action === 'delete') void controller.deleteProduct(product).then((ok) => done(ok, `已删除「${product.title}」，可在回收站恢复。`));
    else if (action === 'restore') void controller.restoreArchivedProduct(product).then((updated) => done(Boolean(updated), `已恢复「${product.title}」。`));
    else void controller.restoreDeletedProduct(product.id).then((restored) => done(Boolean(restored), `已从回收站恢复「${product.title}」。`));
  };

  useEffect(() => {
    let cancelled = false;
    if (!currentAccountId || products.length === 0) {
      setAutomationSummaries({});
      return () => { cancelled = true; };
    }
    void Promise.all(products.map(async (product) => {
      try {
        const config = await automationApi.getConfig(product.id);
        const enabled = [config.delivery, config.reprice, config.gift, config.review].filter((rule) => rule.enabled).length;
        const detail = enabled ? `${config.delivery.enabled ? '发货 ✓' : '发货 —'}　${config.reprice.enabled ? '改价 ✓' : '改价 —'}　${config.gift.enabled ? '赠品 ✓' : '赠品 —'}　${config.review.enabled ? `求评 ${config.review.reviewInitialMinutes ?? 72 * 60}分钟/${config.review.reviewMaxCount ?? 1}次` : '求评 —'}` : '';
        return [product.id, { label: enabled ? `${enabled}/4 已启用` : '未配置', detail, tone: enabled > 0 ? 'ok' : 'muted' }] as const;
      } catch {
        return [product.id, { label: '读取失败', detail: '自动化配置暂不可用', tone: 'warn' }] as const;
      }
    })).then((entries) => { if (!cancelled) setAutomationSummaries(Object.fromEntries(entries)); });
    return () => { cancelled = true; };
  }, [automationApi, currentAccountId, products]);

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
        <ProductToolbar currentAccount={currentAccount} contextLoading={accountsLoading} contextError={accountsError} contextMissing={contextMissing} filters={controller.filters} phase={listPhase} syncing={controller.mutation.phase === 'saving'} selectedCount={selectedProductIds.length} onKeywordChange={controller.setKeyword} onStatusChange={(status) => controller.setFilters((previous) => ({ ...previous, status, page: 1 }))} onRefresh={recycleBin ? controller.loadDeleted : controller.reload} onSync={() => { if (currentAccountId) void controller.syncFromXianyu(currentAccountId); }} onCreate={() => { if (!currentAccountId) return; openProductEditor({ mode: 'create' }); }} onChooseAccount={() => { window.history.pushState({}, '', buildAccountsReauthorizePath()); window.dispatchEvent(new PopStateEvent('popstate')); }} onBatchConfigure={openBatchAutomation} onOpenRecycleBin={recycleBin ? exitRecycleBin : openRecycleBin} onOpenAutoListing={() => setAutoListingOpen(true)} recycleBin={recycleBin} />
        {recycleBin && <div className="products-recycle-bin-banner" role="status">回收站：这里只放本地删除的商品，闲鱼上的商品不受影响。恢复后回到原来的状态。</div>}
        {listPhase === 'success' && pageData && <ProductTable products={products} page={pageData.page} totalPages={pageData.totalPages} total={pageData.total} sortBy={controller.filters.sortBy ?? 'xianyuOrder'} sortOrder={controller.filters.sortOrder ?? 'asc'} onSortChange={(sortBy, sortOrder) => controller.setFilters((previous) => ({ ...previous, sortBy, sortOrder, page: 1 }))} onPageChange={(page) => controller.setFilters((previous) => ({ ...previous, page }))} onOpen={openProduct} onOpenXianyuDetail={openXianyuDetail} onOpenKnowledgeBase={openKnowledgeBase} selectedIds={selectedProductIds} onToggleSelected={(productId) => setSelectedProductIds((previous) => previous.includes(productId) ? previous.filter((id) => id !== productId) : [...previous, productId])} onToggleAll={(checked) => setSelectedProductIds(checked ? products.map((product) => product.id) : [])} onOpenAutomation={(productId) => { setAutomationNotice(null); openAutomation(productId); }} automationSummary={(product) => automationSummaries[product.id] ?? { label: '读取中...', detail: '正在读取规则', tone: 'muted' }} onToggleAutoReply={(product, enabled) => { setAutoReplyPendingId(product.id); void controller.setAutoReplyEnabled(product, enabled).finally(() => setAutoReplyPendingId((current) => current === product.id ? undefined : current)); }} autoReplyPendingId={autoReplyPendingId} onArchive={(product) => runManageAction(product, 'archive')} onDelete={(product) => runManageAction(product, 'delete')} onRestore={(product) => runManageAction(product, recycleBin ? 'restoreDeleted' : 'restore')} actionPendingId={managePendingId} recycleBin={recycleBin} />}
        <ProductListStateView phase={listPhase} error={listError} onRetry={recycleBin ? controller.loadDeleted : controller.reload} accountSelectionRequired={contextMissing} />
      </article>
      <ProductDetailPanel state={controller.detail} onClose={controller.closeProduct} onRetry={() => controller.detail.productId && controller.openProduct(controller.detail.productId)} onEdit={(product) => { controller.closeProduct(); openProductEditor({ mode: 'edit', product }); }} onArchive={async (product) => { setManagePendingId(product.id); const updated = await controller.archiveProduct(product); setManagePendingId((current) => current === product.id ? undefined : current); if (updated) setManageNotice(`已归档「${product.title}」。`); return Boolean(updated); }} onDelete={async (product) => { setManagePendingId(product.id); const ok = await controller.deleteProduct(product); setManagePendingId((current) => current === product.id ? undefined : current); if (ok) setManageNotice(`已删除「${product.title}」，可在回收站恢复。`); return ok; }} onRestore={async (product) => { setManagePendingId(product.id); const updated = await controller.restoreArchivedProduct(product); setManagePendingId((current) => current === product.id ? undefined : current); if (updated) setManageNotice(`已恢复「${product.title}」。`); return Boolean(updated); }} actionPending={Boolean(managePendingId)} onCreateSku={async (product, input) => Boolean(await controller.createSku(product, input))} onUpdateSku={async (product, skuId, patch) => Boolean(await controller.updateSku(product, skuId, patch))} onArchiveSku={async (product, skuId) => Boolean(await controller.archiveSku(product, skuId))} skuError={controller.mutation.error} />
      {knowledgeBaseProductId && products.find((product) => product.id === knowledgeBaseProductId) && <ProductKnowledgeBaseModal product={products.find((product) => product.id === knowledgeBaseProductId)!} saving={controller.mutation.phase === 'saving'} error={controller.mutation.error} onClose={() => { setKnowledgeBaseProductId(undefined); controller.clearMutation(); }} onSave={async (knowledgeBase) => Boolean(await controller.updateKnowledgeBase(products.find((product) => product.id === knowledgeBaseProductId)!, knowledgeBase))} onGenerateFromConversations={(product) => controller.generateKnowledgeBaseFromConversations(product)} onOptimizeKnowledgeBase={(product) => controller.optimizeKnowledgeBase(product)} />}
      <XianyuDetailDrawer state={controller.xianyuDetail} onClose={controller.closeXianyuDetail} onRetry={() => controller.xianyuDetail.productId && controller.openXianyuDetail(controller.xianyuDetail.productId)} onSync={() => controller.xianyuDetail.productId && controller.syncXianyuDetail(controller.xianyuDetail.productId)} onChooseAccount={() => { window.history.pushState({}, '', buildAccountsReauthorizePath(currentAccountId)); window.dispatchEvent(new PopStateEvent('popstate')); }} />
      {drawer && <ProductDrawer mode={drawer.mode} accountId={currentAccountId} product={drawer.product} error={controller.mutation.error} saving={controller.mutation.phase === 'saving'} onClose={() => setDrawer(null)} onCreate={async (values) => Boolean(await controller.createDraft(values))} onUpdate={async (productId, patch, configVersion) => Boolean(await controller.updateDraft(productId, patch, configVersion))} onPublish={controller.publishProduct} previewProduct={controller.previewProduct} optimizeDescription={async (input) => controller.optimizeDescription({ accountId: currentAccountId ?? '', ...input })} />}
      {autoListingOpen && <AutoListingWizard api={autoListingApi} accountId={currentAccountId} onClose={() => setAutoListingOpen(false)} onPublished={() => { setAutoListingOpen(false); void controller.reload(); }} />}
      {automationNotice && <Toast message={automationNotice} tone="success" onDismiss={() => setAutomationNotice(null)} />}
      {manageNotice && <Toast message={manageNotice} tone="success" onDismiss={() => setManageNotice(null)} />}
      {automationErrorToast && <Toast message={automationErrorToast} tone="error" onDismiss={() => setAutomationErrorToast(null)} />}
      {syncToast && <Toast message={syncToast} tone="error" onDismiss={() => setSyncToast(null)} />}
      <AutomationDrawer open={Boolean(automationProductId)} product={products.find((product) => product.id === automationProductId) ?? null} accountLabel={currentAccount?.displayName ?? '当前账号'} config={automationController.config} coupons={automationController.coupons} loadPhase={automationController.loadPhase} savePhase={automationController.savePhase} error={automationController.error} draft={automationProductId ? automationDrafts[`${currentAccountId ?? 'unknown'}:${automationProductId}`] ?? null : null} onClose={(draft) => { if (automationProductId && draft) setAutomationDrafts((previous) => ({ ...previous, [`${currentAccountId ?? 'unknown'}:${automationProductId}`]: draft })); setAutomationProductId(undefined); }} onSave={async (input) => { const savingProductId = automationProductId; const result = await automationController.save(input); if (result) { if (savingProductId) setAutomationDrafts((previous) => { const next = { ...previous }; delete next[`${currentAccountId ?? 'unknown'}:${savingProductId}`]; return next; }); setAutomationProductId(undefined); setAutomationNotice('商品自动化配置已保存'); void controller.reload(); } return result; }} />
      <BatchAutomationDialog open={batchOpen} productIds={selectedProductIds} error={automationController.error} onCancel={() => setBatchOpen(false)} onSave={async (input) => { const result = await automationController.saveBatch(input); if (result) { setAutomationNotice(`已保存 ${result.updatedCount} 件商品的自动化规则`); setBatchOpen(false); setSelectedProductIds([]); } return result; }} />
      {accountsError && <div className="products-inline-error" role="alert">账号上下文加载失败：{accountsError}</div>}
    </section>
  );
}
