-- Expand workspace confirmation actions to cover full platform takeover operations
-- (order delivery lifecycle, product/order sync, account login recovery, and controlled buyer messaging).
-- Keep replay-safe when a later migration already persisted newer actions; later migrations restore the full set.
DO $$
BEGIN
  IF to_regclass('workspace.confirmations') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM workspace.confirmations
      WHERE action NOT IN (
        'product_publish',
        'product_update',
        'product_sync',
        'coupon_create',
        'agent_settings_update',
        'product_knowledge_update',
        'product_automation_update',
        'coupon_update',
        'coupon_enable',
        'coupon_disable',
        'coupon_bind',
        'coupon_unbind',
        'coupon_void',
        'coupon_copy',
        'model_settings_update',
        'order_deliver',
        'order_retry',
        'order_cancel',
        'order_refresh',
        'account_login_recovery',
        'message_send'
      )
    ) THEN
    ALTER TABLE workspace.confirmations DROP CONSTRAINT IF EXISTS confirmations_action_check;
    ALTER TABLE workspace.confirmations DROP CONSTRAINT IF EXISTS workspace_confirmations_action_check;
    ALTER TABLE workspace.confirmations
      ADD CONSTRAINT confirmations_action_check CHECK (action IN (
        'product_publish',
        'product_update',
        'product_sync',
        'coupon_create',
        'agent_settings_update',
        'product_knowledge_update',
        'product_automation_update',
        'coupon_update',
        'coupon_enable',
        'coupon_disable',
        'coupon_bind',
        'coupon_unbind',
        'coupon_void',
        'coupon_copy',
        'model_settings_update',
        'order_deliver',
        'order_retry',
        'order_cancel',
        'order_refresh',
        'account_login_recovery',
        'message_send'
      ));
  END IF;
END $$;
