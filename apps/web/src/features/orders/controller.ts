import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createMockOrdersApi, type OrdersApi } from './api';
import type { DeliveryRecordVM, OrderAutoDeliveryRetryResult, OrderDeliveriesVM, OrderDeliveryResult, OrderDetailState, OrderFilters, OrdersLoadError, OrderQueryState } from './types';

const defaultApi = createMockOrdersApi();

export function toOrdersLoadError(error: unknown): OrdersLoadError {
  const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status?: unknown }).status) : undefined;
  if (status === 403) return { code: 'FORBIDDEN', message: '当前管理员没有读取订单的权限。', retryable: false };
  if (status === 404) return { code: 'NOT_FOUND', message: '订单不存在或已被归档。', retryable: false };
  if (error instanceof TypeError) return { code: 'NETWORK_ERROR', message: '订单服务暂时不可用，请检查连接后重试。', retryable: true };
  return { code: 'UNKNOWN', message: error instanceof Error ? error.message : '订单列表加载失败，请重试。', retryable: true };
}

export function toOrdersSyncError(error: unknown): OrdersLoadError {
  const mapped = toOrdersLoadError(error);
  if (mapped.code === 'FORBIDDEN' || mapped.code === 'NOT_FOUND') return mapped;
  return { ...mapped, message: mapped.code === 'NETWORK_ERROR' ? '订单同步失败，请检查连接后重试。' : '订单同步失败，请稍后重试。' };
}

export function toOrdersRetryDeliveryError(error: unknown): OrdersLoadError {
  const mapped = toOrdersLoadError(error);
  if (mapped.code === 'FORBIDDEN') return { ...mapped, message: '当前管理员没有操作该订单发货的权限。' };
  if (mapped.code === 'NOT_FOUND') return mapped;
  if (mapped.code === 'NETWORK_ERROR') return { ...mapped, message: '重试发货请求失败，请检查连接后重试。' };
  return { ...mapped, message: error instanceof Error && error.message.trim() ? error.message.trim() : '重试发货失败，请稍后重试。' };
}

export function toOrdersDeliveryError(error: unknown, action: 'deliver' | 'retry' | 'cancel'): OrdersLoadError {
  const mapped = toOrdersLoadError(error);
  const verb = action === 'deliver' ? '发货' : action === 'retry' ? '重试发货' : '取消发货';
  if (mapped.code === 'FORBIDDEN') return { ...mapped, message: `当前管理员没有操作该订单${verb}的权限。` };
  if (mapped.code === 'NOT_FOUND') return mapped;
  if (mapped.code === 'NETWORK_ERROR') return { ...mapped, message: `${verb}请求失败，请检查连接后重试。` };
  return { ...mapped, message: error instanceof Error && error.message.trim() ? error.message.trim() : `${verb}失败，请稍后重试。` };
}

export interface OrderDeliveriesState {
  phase: 'idle' | 'loading' | 'success' | 'error';
  orderNo?: string;
  records: DeliveryRecordVM[];
  error: OrdersLoadError | null;
}

export interface OrdersActionNotice {
  id: number;
  tone: 'success' | 'info' | 'error';
  message: string;
}

export async function executeOrderRetryAutoDelivery(input: {
  orderNo: string;
  accountId?: string;
  filtersAccountId?: string;
  api: Pick<OrdersApi, 'retryAutoDelivery'>;
  retryingSet: Set<string>;
  setRetrying: (orderNo: string, active: boolean) => void;
  setNotice: (tone: OrdersActionNotice['tone'], message: string) => void;
  reload: () => Promise<void>;
  getCurrentDetailOrderNo: () => string | undefined;
  openOrder: (orderNo: string) => Promise<void>;
}): Promise<OrderAutoDeliveryRetryResult | null> {
  if (!input.api.retryAutoDelivery || input.retryingSet.has(input.orderNo)) return null;
  input.retryingSet.add(input.orderNo);
  input.setRetrying(input.orderNo, true);
  try {
    const targetAccountId = input.accountId ?? (input.filtersAccountId !== '__no_active_account__' ? input.filtersAccountId : undefined);
    const result = await input.api.retryAutoDelivery(input.orderNo, targetAccountId);
    const tone: OrdersActionNotice['tone'] = result.outcome === 'succeeded'
      ? 'success'
      : result.outcome === 'already_delivered'
        ? 'info'
        : 'error';
    const fallbackMessage = result.outcome === 'succeeded'
      ? '重试发货成功'
      : result.outcome === 'already_delivered'
        ? '订单已发货，已同步最新状态，未重复发货'
        : '重试发货失败，请稍后重试';
    input.setNotice(tone, result.message || fallbackMessage);
    await input.reload();
    if (input.getCurrentDetailOrderNo() === input.orderNo) void input.openOrder(input.orderNo);
    return result;
  } catch (error) {
    const mapped = toOrdersRetryDeliveryError(error);
    input.setNotice('error', mapped.message);
    return null;
  } finally {
    input.retryingSet.delete(input.orderNo);
    input.setRetrying(input.orderNo, false);
  }
}

export interface OrderDeliveryActionInput {
  orderNo: string;
  accountId?: string;
  filtersAccountId?: string;
  busySet: Set<string>;
  setBusy: (orderNo: string, active: boolean) => void;
  setNotice: (tone: OrdersActionNotice['tone'], message: string) => void;
  reload: () => Promise<void>;
  reloadDeliveries: (orderNo: string) => Promise<void>;
  getCurrentDetailOrderNo: () => string | undefined;
  openOrder: (orderNo: string) => Promise<void>;
}

function resolveDeliveryAccountId(input: Pick<OrderDeliveryActionInput, 'accountId' | 'filtersAccountId'>): string | undefined {
  return input.accountId ?? (input.filtersAccountId !== '__no_active_account__' ? input.filtersAccountId : undefined);
}

export async function executeOrderDeliveryAction<T>(input: OrderDeliveryActionInput & {
  kind: 'deliver' | 'retry' | 'cancel';
  action: (orderNo: string, accountId?: string) => Promise<T>;
  successMessage: string;
}): Promise<T | null> {
  if (input.busySet.has(input.orderNo)) return null;
  input.busySet.add(input.orderNo);
  input.setBusy(input.orderNo, true);
  try {
    const result = await input.action(input.orderNo, resolveDeliveryAccountId(input));
    input.setNotice('success', input.successMessage);
    await input.reload();
    await input.reloadDeliveries(input.orderNo);
    if (input.getCurrentDetailOrderNo() === input.orderNo) void input.openOrder(input.orderNo);
    return result;
  } catch (error) {
    const mapped = toOrdersDeliveryError(error, input.kind);
    input.setNotice('error', mapped.message);
    return null;
  } finally {
    input.busySet.delete(input.orderNo);
    input.setBusy(input.orderNo, false);
  }
}

/**
 * Record-based retry (stage 3 D-07, POST /orders/:orderNo/retry). The
 * latest delivery record decides: only a `failed` latest attempt may be
 * retried directly. An `unknown` latest attempt means the remote outcome
 * is unconfirmed — never retry blindly; the operator reconciles in the
 * Xianyu app first (the backend enforces the same rule with 409).
 */
export async function executeOrderRetryDelivery(input: OrderDeliveryActionInput & {
  api: Pick<OrdersApi, 'retryDelivery' | 'listDeliveries'>;
}): Promise<OrderDeliveryResult | null> {
  if (!input.api.retryDelivery || input.busySet.has(input.orderNo)) return null;
  const targetAccountId = resolveDeliveryAccountId(input);
  let latest: DeliveryRecordVM | undefined;
  if (input.api.listDeliveries) {
    try {
      const deliveries = await input.api.listDeliveries(input.orderNo, targetAccountId);
      latest = deliveries.records[0];
    } catch {
      // Fall through: the retry call itself surfaces the failure.
    }
  }
  if (latest) {
    if (latest.status === 'unknown') {
      input.setNotice('error', '最新一次发货结果未知，请先在闲鱼 App 核对发货状态，确认后再重试。');
      return null;
    }
    if (latest.status !== 'failed') {
      input.setNotice('error', latest.status === 'succeeded' ? '最新一次发货已成功，无需重试。' : '当前没有可重试的失败发货记录。');
      return null;
    }
  }
  return executeOrderDeliveryAction({
    ...input,
    kind: 'retry',
    action: (orderNo, accountId) => input.api.retryDelivery!(orderNo, accountId),
    successMessage: '重试发货成功',
  });
}

export interface OrdersController {
  filters: OrderFilters;
  setFilters: (filters: OrderFilters | ((previous: OrderFilters) => OrderFilters)) => void;
  setKeyword: (keyword: string) => void;
  reload: () => Promise<void>;
  refreshFromXianyu: () => Promise<void>;
  syncing: boolean;
  syncError: OrdersLoadError | null;
  retryingOrderNos: Record<string, boolean>;
  deliveringOrderNos: Record<string, boolean>;
  cancellingOrderNos: Record<string, boolean>;
  deliverOrder: (orderNo: string, accountId?: string) => Promise<OrderDeliveryResult | null>;
  retryDelivery: (orderNo: string, accountId?: string) => Promise<OrderDeliveryResult | null>;
  cancelDelivery: (orderNo: string, accountId?: string) => Promise<DeliveryRecordVM | null>;
  deliveries: OrderDeliveriesState;
  loadDeliveries: (orderNo: string) => Promise<void>;
  actionNotice: OrdersActionNotice | null;
  clearActionNotice: () => void;
  openOrder: (orderNo: string) => Promise<void>;
  closeOrder: () => void;
  state: OrderQueryState;
  detail: OrderDetailState;
}

export function useOrdersController(options: { api?: OrdersApi; initialFilters?: OrderFilters } = {}): OrdersController {
  const api = options.api ?? defaultApi;
  const [filters, setFilters] = useState<OrderFilters>({ page: 1, pageSize: 20, sortBy: 'createdAt', sortOrder: 'desc', ...options.initialFilters });
  const [state, setState] = useState<OrderQueryState>({ phase: 'idle', data: null, error: null });
  const [detail, setDetail] = useState<OrderDetailState>({ phase: 'idle', data: null, error: null });
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<OrdersLoadError | null>(null);
  const [retryingOrderNos, setRetryingOrderNos] = useState<Record<string, boolean>>({});
  const [deliveringOrderNos, setDeliveringOrderNos] = useState<Record<string, boolean>>({});
  const [cancellingOrderNos, setCancellingOrderNos] = useState<Record<string, boolean>>({});
  const [deliveries, setDeliveries] = useState<OrderDeliveriesState>({ phase: 'idle', records: [], error: null });
  const [actionNotice, setActionNotice] = useState<OrdersActionNotice | null>(null);
  const requestId = useRef(0);
  const detailRequestId = useRef(0);
  const detailOrderNoRef = useRef<string | undefined>(undefined);
  const noticeId = useRef(0);
  const retryingSet = useRef<Set<string>>(new Set());
  const deliveringSet = useRef<Set<string>>(new Set());
  const cancellingSet = useRef<Set<string>>(new Set());
  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  const reload = useCallback(async () => {
    const current = ++requestId.current;
    setState((previous) => ({ ...previous, phase: 'loading', error: null }));
    try {
      const data = await api.list(filters);
      if (current !== requestId.current) return;
      setState({ phase: data.items.length ? 'success' : 'empty', data, error: null });
    } catch (error) {
      if (current !== requestId.current) return;
      const mapped = toOrdersLoadError(error);
      setState({ phase: mapped.code === 'FORBIDDEN' ? 'forbidden' : 'error', data: null, error: mapped });
    }
  }, [api, filters]);

  useEffect(() => {
    // AccountContext uses a sentinel while accounts are still loading or none is selected.
    // Do not send that UI-only value to the scoped API and surface a misleading 403 state.
    if (filters.accountId === '__no_active_account__') {
      requestId.current += 1;
      setState({ phase: 'idle', data: null, error: null });
      return;
    }
    void reload();
  }, [filters.accountId, filtersKey, reload]);

  const refreshFromXianyu = useCallback(async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      await api.refresh(filters.accountId);
      await reload();
    } catch (error) {
      setSyncError(toOrdersSyncError(error));
    } finally {
      setSyncing(false);
    }
  }, [api, filters.accountId, reload]);
  const loadDeliveries = useCallback(async (orderNo: string) => {
    if (!api.listDeliveries) { setDeliveries({ phase: 'success', orderNo, records: [], error: null }); return; }
    setDeliveries({ phase: 'loading', orderNo, records: [], error: null });
    try {
      const targetAccountId = filters.accountId !== '__no_active_account__' ? filters.accountId : undefined;
      const result: OrderDeliveriesVM = await api.listDeliveries(orderNo, targetAccountId);
      setDeliveries({ phase: 'success', orderNo, records: result.records, error: null });
    } catch (error) {
      const mapped = toOrdersLoadError(error);
      setDeliveries({ phase: 'error', orderNo, records: [], error: mapped });
    }
  }, [api, filters.accountId]);
  const openOrder = useCallback(async (orderNo: string) => {
    const current = ++detailRequestId.current;
    detailOrderNoRef.current = orderNo;
    setDetail({ phase: 'loading', orderNo, data: null, error: null });
    try {
      const data = await api.getDetail(orderNo, filters.accountId);
      if (current !== detailRequestId.current) return;
      setDetail({ phase: 'success', orderNo, data, error: null });
      void loadDeliveries(orderNo);
    } catch (error) {
      if (current !== detailRequestId.current) return;
      const mapped = toOrdersLoadError(error);
      setDetail({ phase: mapped.code === 'FORBIDDEN' ? 'forbidden' : 'error', orderNo, data: null, error: mapped });
    }
  }, [api, filters.accountId, loadDeliveries]);
  const closeOrder = useCallback(() => { detailRequestId.current += 1; detailOrderNoRef.current = undefined; setDetail({ phase: 'idle', data: null, error: null }); setDeliveries({ phase: 'idle', records: [], error: null }); }, []);
  const clearActionNotice = useCallback(() => { setActionNotice(null); }, []);
  const setBusyMap = (setter: (updater: (previous: Record<string, boolean>) => Record<string, boolean>) => void) => (orderNo: string, active: boolean) => {
    setter((previous) => {
      if (active) return { ...previous, [orderNo]: true };
      if (!previous[orderNo]) return previous;
      const next = { ...previous };
      delete next[orderNo];
      return next;
    });
  };
  const deliveryActionBase = {
    filtersAccountId: filters.accountId,
    setNotice: (tone: OrdersActionNotice['tone'], message: string) => setActionNotice({ id: ++noticeId.current, tone, message }),
    reload,
    reloadDeliveries: loadDeliveries,
    getCurrentDetailOrderNo: () => detailOrderNoRef.current,
    openOrder,
  };
  const deliverOrder = useCallback((orderNo: string, accountId?: string): Promise<OrderDeliveryResult | null> => {
    if (!api.deliver) { setActionNotice({ id: ++noticeId.current, tone: 'error', message: '当前版本不支持手动发货。' }); return Promise.resolve(null); }
    return executeOrderDeliveryAction({
      ...deliveryActionBase,
      orderNo,
      accountId,
      busySet: deliveringSet.current,
      setBusy: setBusyMap(setDeliveringOrderNos),
      kind: 'deliver',
      action: (targetOrderNo, targetAccountId) => api.deliver!(targetOrderNo, targetAccountId),
      successMessage: '发货成功',
    });
  }, [api, filters.accountId, loadDeliveries, openOrder, reload]);
  const retryDelivery = useCallback((orderNo: string, accountId?: string): Promise<OrderDeliveryResult | null> => executeOrderRetryDelivery({
    ...deliveryActionBase,
    orderNo,
    accountId,
    api,
    busySet: retryingSet.current,
    setBusy: setBusyMap(setRetryingOrderNos),
  }), [api, filters.accountId, loadDeliveries, openOrder, reload]);
  const cancelDelivery = useCallback((orderNo: string, accountId?: string): Promise<DeliveryRecordVM | null> => {
    if (!api.cancelDelivery) { setActionNotice({ id: ++noticeId.current, tone: 'error', message: '当前版本不支持取消发货。' }); return Promise.resolve(null); }
    return executeOrderDeliveryAction({
      ...deliveryActionBase,
      orderNo,
      accountId,
      busySet: cancellingSet.current,
      setBusy: setBusyMap(setCancellingOrderNos),
      kind: 'cancel',
      action: (targetOrderNo, targetAccountId) => api.cancelDelivery!(targetOrderNo, targetAccountId),
      successMessage: '已取消本地发货记录，闲鱼订单状态不受影响',
    });
  }, [api, filters.accountId, loadDeliveries, openOrder, reload]);
  const setKeyword = useCallback((keyword: string) => setFilters((previous) => ({ ...previous, keyword, page: 1 })), []);

  return { filters, setFilters, setKeyword, reload, refreshFromXianyu, syncing, syncError, retryingOrderNos, deliveringOrderNos, cancellingOrderNos, deliverOrder, retryDelivery, cancelDelivery, deliveries, loadDeliveries, actionNotice, clearActionNotice, openOrder, closeOrder, state, detail };
}
