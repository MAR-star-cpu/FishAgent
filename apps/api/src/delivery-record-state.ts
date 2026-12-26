import type { DeliveryRecordStatus, DeliveryStatus, Store } from './domain.js';

export type DeliveryRecordUpdate = Parameters<Store['updateDeliveryRecord']>[0];

// "running" owns the external dispatch. Once claimed, a local cancellation
// can no longer promise that the buyer did not receive the delivery.
const nextStates: Record<DeliveryRecordStatus, readonly DeliveryRecordStatus[]> = {
  pending: ['running', 'failed', 'cancelled', 'unknown', 'succeeded'],
  running: ['succeeded', 'failed', 'unknown'],
  unknown: ['succeeded'],
  failed: ['cancelled'],
  succeeded: [],
  cancelled: [],
};

export function canTransitionDelivery(current: DeliveryRecordStatus, target: DeliveryRecordStatus, order: DeliveryStatus): boolean {
  if (!nextStates[current].includes(target)) return false;
  if (target === 'running' || target === 'cancelled') return order === 'pending' || order === 'failed';
  return true;
}

export function deliveryOrderState(input: DeliveryRecordUpdate): { status: DeliveryStatus; reason?: string } {
  switch (input.status) {
    case 'running': return { status: 'reserving' };
    case 'succeeded': return { status: 'delivered' };
    case 'cancelled': return { status: 'cancelled' };
    case 'unknown':
    case 'failed': return { status: 'failed', reason: input.failureCode ?? input.failureMessage ?? 'DELIVERY_FAILED' };
    default: throw new Error('DELIVERY_TRANSITION_INVALID');
  }
}
