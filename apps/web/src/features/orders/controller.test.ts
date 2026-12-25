import { describe, expect, it, vi } from 'vitest';
import { executeOrderDeliveryAction, executeOrderRetryAutoDelivery, executeOrderRetryDelivery, toOrdersDeliveryError, toOrdersLoadError, toOrdersRetryDeliveryError, toOrdersSyncError } from './controller';
import type { DeliveryRecordVM, OrderAutoDeliveryRetryResult, OrderDeliveryResult } from './types';

describe('orders controller error mapping', () => {
  it('maps permission and missing order errors', () => {
    expect(toOrdersLoadError({ status: 403 })).toMatchObject({ code: 'FORBIDDEN', retryable: false });
    expect(toOrdersLoadError({ status: 404 })).toMatchObject({ code: 'NOT_FOUND', retryable: false });
  });

  it('keeps network errors retryable', () => {
    expect(toOrdersLoadError(new TypeError('fetch failed'))).toMatchObject({ code: 'NETWORK_ERROR', retryable: true });
  });

  it('uses an explicit sync failure message for external refresh errors', () => {
    expect(toOrdersSyncError(new Error('upstream failed'))).toMatchObject({ code: 'UNKNOWN', message: '订单同步失败，请稍后重试。', retryable: true });
    expect(toOrdersSyncError(new TypeError('fetch failed'))).toMatchObject({ code: 'NETWORK_ERROR', message: '订单同步失败，请检查连接后重试。', retryable: true });
  });

  it('maps retry auto-delivery errors cleanly', () => {
    expect(toOrdersRetryDeliveryError({ status: 403 })).toMatchObject({ code: 'FORBIDDEN', message: '当前管理员没有操作该订单发货的权限。', retryable: false });
    expect(toOrdersRetryDeliveryError(new TypeError('fetch failed'))).toMatchObject({ code: 'NETWORK_ERROR', message: '重试发货请求失败，请检查连接后重试。', retryable: true });
    expect(toOrdersRetryDeliveryError(new Error('当前订单不是发货失败状态，无需重试发货'))).toMatchObject({ code: 'UNKNOWN', message: '当前订单不是发货失败状态，无需重试发货' });
  });
});

describe('executeOrderRetryAutoDelivery', () => {
  it('prevents re-entrant clicks per orderNo while allowing independent orders and refreshing without reopening a closed drawer', async () => {
    let resolveFirst!: (value: OrderAutoDeliveryRetryResult) => void;
    const firstPromise = new Promise<OrderAutoDeliveryRetryResult>((resolve) => { resolveFirst = resolve; });
    const retryAutoDelivery = vi.fn((orderNo: string) => {
      if (orderNo === 'O-1') return firstPromise;
      return Promise.resolve<OrderAutoDeliveryRetryResult>({
        orderNo,
        outcome: 'already_delivered',
        status: 'skipped',
        message: '订单已发货，已同步最新状态，未重复发货',
      });
    });
    const retryingSet = new Set<string>();
    const retryingMap: Record<string, boolean> = {};
    const notices: Array<{ tone: string; message: string }> = [];
    const reload = vi.fn(async () => undefined);
    const openOrder = vi.fn(async () => undefined);
    let activeDetailOrderNo: string | undefined = 'O-1';

    const pendingFirst = executeOrderRetryAutoDelivery({
      orderNo: 'O-1',
      accountId: 'A',
      api: { retryAutoDelivery },
      retryingSet,
      setRetrying: (no, active) => { if (active) retryingMap[no] = true; else delete retryingMap[no]; },
      setNotice: (tone, message) => notices.push({ tone, message }),
      reload,
      getCurrentDetailOrderNo: () => activeDetailOrderNo,
      openOrder,
    });

    // Duplicate click on O-1 is ignored while in-flight
    const duplicate = await executeOrderRetryAutoDelivery({
      orderNo: 'O-1',
      accountId: 'A',
      api: { retryAutoDelivery },
      retryingSet,
      setRetrying: (no, active) => { if (active) retryingMap[no] = true; else delete retryingMap[no]; },
      setNotice: (tone, message) => notices.push({ tone, message }),
      reload,
      getCurrentDetailOrderNo: () => activeDetailOrderNo,
      openOrder,
    });
    expect(duplicate).toBeNull();
    expect(retryingMap['O-1']).toBe(true);

    // Different order O-2 can run independently
    const second = await executeOrderRetryAutoDelivery({
      orderNo: 'O-2',
      accountId: 'A',
      api: { retryAutoDelivery },
      retryingSet,
      setRetrying: (no, active) => { if (active) retryingMap[no] = true; else delete retryingMap[no]; },
      setNotice: (tone, message) => notices.push({ tone, message }),
      reload,
      getCurrentDetailOrderNo: () => activeDetailOrderNo,
      openOrder,
    });
    expect(second?.outcome).toBe('already_delivered');
    expect(retryingMap['O-2']).toBeUndefined();
    expect(retryingMap['O-1']).toBe(true);

    // User closes O-1 detail drawer before O-1 finishes; drawer must not reopen
    activeDetailOrderNo = undefined;
    resolveFirst({ orderNo: 'O-1', outcome: 'succeeded', status: 'succeeded', message: '重试发货成功' });
    const first = await pendingFirst;

    expect(first?.outcome).toBe('succeeded');
    expect(retryingMap['O-1']).toBeUndefined();
    expect(retryAutoDelivery).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(openOrder).not.toHaveBeenCalled();
    expect(notices).toEqual([
      { tone: 'info', message: '订单已发货，已同步最新状态，未重复发货' },
      { tone: 'success', message: '重试发货成功' },
    ]);
  });
});

describe('executeOrderRetryDelivery (stage 3 D-07)', () => {
  function baseInput(overrides: Partial<Parameters<typeof executeOrderRetryDelivery>[0]> = {}) {
    const busySet = new Set<string>();
    const busyMap: Record<string, boolean> = {};
    const notices: Array<{ tone: string; message: string }> = [];
    const reload = vi.fn(async () => undefined);
    const reloadDeliveries = vi.fn(async () => undefined);
    const openOrder = vi.fn(async () => undefined);
    return {
      input: {
        orderNo: 'O-1',
        accountId: 'A',
        api: {
          retryDelivery: vi.fn(async (): Promise<OrderDeliveryResult> => ({ record: { id: 'd-2', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'succeeded', attempt: 2, createdAt: '2026-09-20T10:00:00Z', updatedAt: '2026-09-20T10:00:00Z' }, order: undefined, idempotent: false })),
          listDeliveries: vi.fn(async () => ({ orderNo: 'O-1', accountId: 'A', records: [] as DeliveryRecordVM[] })),
        },
        busySet,
        setBusy: (orderNo: string, active: boolean) => { if (active) busyMap[orderNo] = true; else delete busyMap[orderNo]; },
        setNotice: (tone: 'success' | 'error' | 'info', message: string) => notices.push({ tone, message }),
        reload,
        reloadDeliveries,
        getCurrentDetailOrderNo: () => undefined as string | undefined,
        openOrder,
        ...overrides,
      },
      busySet,
      busyMap,
      notices,
      reload,
      reloadDeliveries,
      openOrder,
    };
  }

  it('retries when the latest record failed and refreshes list and deliveries', async () => {
    const { input, notices, reload, reloadDeliveries } = baseInput({
      api: {
        retryDelivery: vi.fn(async (): Promise<OrderDeliveryResult> => ({ record: { id: 'd-2', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'succeeded', attempt: 2, createdAt: '2026-09-20T10:00:00Z', updatedAt: '2026-09-20T10:00:00Z' }, order: undefined, idempotent: false })),
        listDeliveries: vi.fn(async () => ({ orderNo: 'O-1', accountId: 'A', records: [{ id: 'd-1', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'failed', attempt: 1, failureCode: 'XIANYU_IM_NOT_READY', failureMessage: '未找到可交付配置', createdAt: '2026-09-20T09:00:00Z', updatedAt: '2026-09-20T09:00:00Z' } as DeliveryRecordVM] })),
      },
    });
    const result = await executeOrderRetryDelivery(input);
    expect(result?.record.status).toBe('succeeded');
    expect(input.api.retryDelivery).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadDeliveries).toHaveBeenCalledWith('O-1');
    expect(notices).toEqual([{ tone: 'success', message: '重试发货成功' }]);
  });

  it('refuses to retry when the latest record is unknown and never calls the API', async () => {
    const { input, notices } = baseInput({
      api: {
        retryDelivery: vi.fn(async (): Promise<OrderDeliveryResult> => ({ record: { id: 'd-2', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'succeeded', attempt: 2, createdAt: '2026-09-20T10:00:00Z', updatedAt: '2026-09-20T10:00:00Z' }, order: undefined, idempotent: false })),
        listDeliveries: vi.fn(async () => ({ orderNo: 'O-1', accountId: 'A', records: [{ id: 'd-1', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'unknown', attempt: 1, createdAt: '2026-09-20T09:00:00Z', updatedAt: '2026-09-20T09:00:00Z' } as DeliveryRecordVM] })),
      },
    });
    const result = await executeOrderRetryDelivery(input);
    expect(result).toBeNull();
    expect(input.api.retryDelivery).not.toHaveBeenCalled();
    expect(notices).toEqual([{ tone: 'error', message: '最新一次发货结果未知，请先在闲鱼 App 核对发货状态，确认后再重试。' }]);
  });

  it('refuses to retry when the latest record already succeeded', async () => {
    const { input, notices } = baseInput({
      api: {
        retryDelivery: vi.fn(async (): Promise<OrderDeliveryResult> => ({ record: { id: 'd-2', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'succeeded', attempt: 2, createdAt: '2026-09-20T10:00:00Z', updatedAt: '2026-09-20T10:00:00Z' }, order: undefined, idempotent: false })),
        listDeliveries: vi.fn(async () => ({ orderNo: 'O-1', accountId: 'A', records: [{ id: 'd-1', orderNo: 'O-1', deliveryType: 'coupon_only', status: 'succeeded', attempt: 1, deliveredAt: '2026-09-20T09:30:00Z', createdAt: '2026-09-20T09:00:00Z', updatedAt: '2026-09-20T09:30:00Z' } as DeliveryRecordVM] })),
      },
    });
    const result = await executeOrderRetryDelivery(input);
    expect(result).toBeNull();
    expect(input.api.retryDelivery).not.toHaveBeenCalled();
    expect(notices).toEqual([{ tone: 'error', message: '最新一次发货已成功，无需重试。' }]);
  });
});

describe('executeOrderDeliveryAction (stage 3 D-07)', () => {
  it('maps deliver/cancel errors and clears the busy flag', async () => {
    expect(toOrdersDeliveryError({ status: 403 }, 'cancel')).toMatchObject({ code: 'FORBIDDEN', message: '当前管理员没有操作该订单取消发货的权限。' });
    expect(toOrdersDeliveryError(new TypeError('fetch failed'), 'deliver')).toMatchObject({ code: 'NETWORK_ERROR', message: '发货请求失败，请检查连接后重试。' });
    const busySet = new Set<string>();
    const busyMap: Record<string, boolean> = {};
    const notices: Array<{ tone: string; message: string }> = [];
    const action = vi.fn(async () => { throw new Error('发货被拒绝'); });
    const result = await executeOrderDeliveryAction({
      kind: 'deliver',
      orderNo: 'O-1',
      accountId: 'A',
      action,
      successMessage: '发货成功',
      busySet,
      setBusy: (orderNo, active) => { if (active) busyMap[orderNo] = true; else delete busyMap[orderNo]; },
      setNotice: (tone, message) => notices.push({ tone, message }),
      reload: async () => undefined,
      reloadDeliveries: async () => undefined,
      getCurrentDetailOrderNo: () => undefined,
      openOrder: async () => undefined,
    });
    expect(result).toBeNull();
    expect(busySet.size).toBe(0);
    expect(busyMap['O-1']).toBeUndefined();
    expect(notices).toEqual([{ tone: 'error', message: '发货被拒绝' }]);
  });
});
