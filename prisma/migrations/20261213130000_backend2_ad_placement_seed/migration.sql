-- Tira patrocinada del feed. Precio inicial: 1 XLM por día (crédito de prueba en testnet).
-- El precio todavía no es fijo: se cambia con un UPDATE a esta fila, sin tocar código.
-- capacity_per_day NULL = sin límite (caben tantos anuncios como se paguen).
INSERT INTO `AdPlacement` (`placement_id`, `code`, `name`, `price_per_day`, `price_asset_code`, `price_asset_issuer`, `capacity_per_day`, `active`, `created_at`, `updated_at`)
VALUES ('5b0f3c1e-7a2d-4c1e-9f3a-1d2e3f4a5b6c', 'feed_sponsored_strip', 'Tira patrocinada del feed', 1.0000000, 'XLM', NULL, NULL, true, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3));
