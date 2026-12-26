-- Old synchronizations could overwrite local status without clearing archived_at.
-- An intentional restore always clears archived_at. Retain platform facts and history.
update products.products
set status='archived', config_version=config_version+1, updated_at=now()
where archived_at is not null and status <> 'archived';
