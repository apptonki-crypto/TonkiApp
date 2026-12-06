-- Repara dinámicas desfasadas respecto a su contrato en mainnet. Revisar ANTES de ejecutar:
--   1) Confirmar a qué base apunta DATABASE_URL (producción = Hostinger).
--   2) Correr primero los SELECT y sustituir los ids <...> por los reales.
--   3) Ejecutar dentro de una transacción y hacer COMMIT solo si los conteos son los esperados.

-- 0) Diagnóstico
SELECT dynamic_id, post_id, kind, status, chain_status, contract_id, progress_amount, ends_at, closed_at, updated_at
FROM PostDynamic
WHERE chain_status IN ('pending', 'failed')
   OR (status = 'active' AND contract_id IS NOT NULL)
ORDER BY updated_at DESC;

SELECT job_id, dynamic_id, type, status, attempts, last_error, locked_at
FROM DynamicChainJob
WHERE status IN ('processing', 'failed')
ORDER BY updated_at DESC;

START TRANSACTION;

-- 1) "Promoción hora feliz": el contrato ya está cerrado, la fila sigue activa.
UPDATE PostDynamic
SET status = 'expired', closed_at = COALESCE(closed_at, NOW())
WHERE dynamic_id = '<ID_HORA_FELIZ>' AND status = 'active';

-- 2) "Meta de consumo": el contrato registró $200, la fila marca $0.
UPDATE PostDynamic
SET progress_amount = 200.00
WHERE dynamic_id = '<ID_META_CONSUMO>' AND kind = 'consumption';

-- 3) Job de deploy atorado en processing (la dinámica de tiempo 90a3ec04...): liberarlo para reintento.
UPDATE DynamicChainJob
SET status = 'pending', locked_at = NULL, attempts = 0, next_attempt_at = NOW(), last_error = NULL
WHERE dynamic_id LIKE '90a3ec04%' AND type = 'deploy' AND status = 'processing';

-- 4) QR y código: deploys fallidos -> reintentar (el worker los vuelve a tomar).
UPDATE PostDynamic SET chain_status = 'pending'
WHERE dynamic_id IN ('<ID_QR>', '<ID_CODIGO>') AND chain_status = 'failed';

UPDATE DynamicChainJob
SET status = 'pending', locked_at = NULL, attempts = 0, next_attempt_at = NOW(), last_error = NULL
WHERE dynamic_id IN ('<ID_QR>', '<ID_CODIGO>') AND type = 'deploy' AND status = 'failed';

-- Revisar "rows affected" de cada UPDATE; luego:
-- COMMIT;   -- o ROLLBACK;
