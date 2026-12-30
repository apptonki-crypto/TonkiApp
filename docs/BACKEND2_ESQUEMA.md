# Backend 2 — esquema de anuncios, campaigns y cupones

13 de diciembre de 2026. Tablas nuevas para anuncios, ledger, loyalty y cupones. Migración: `prisma/migrations/20261213120000_backend2_ads_campaigns_coupons`. Solo agrega tablas y relaciones: no cambia ninguna columna existente.

## Reglas generales

- La **tienda** es un local (`Establishment`). Todo cuelga de `establishment_id`; `admin_id` sirve para autorizar.
- **Día local** = `CHAR(10)` `YYYY-MM-DD` en `America/Mexico_City`, igual que `EstablishmentCheckIn.day` (`visitDayKey`).
- Montos de cripto en `DECIMAL(20,7)` (7 decimales de Stellar). Pesos en `DECIMAL(12,2)`.
- Los estados son `VARCHAR(20)` con sus valores en el comentario del schema.
- Los duplicados se impiden con índices únicos en la BD, no solo en código.
- Todo corre en **testnet**.

## 1. Anuncios

| Tabla | Para qué | Garantías |
|---|---|---|
| `AdPlacement` | Espacio de anuncio. La tira patrocinada es `code = feed_sponsored_strip`. | Precio por día configurable (todavía no es fijo). `capacity_per_day` nulo = sin límite. |
| `AdBooking` | Reserva de un local por fechas, pagada en XLM como la membresía. | `(admin_id, idempotency_key)` único: un reintento no crea otra reserva. `pay_memo` y `pay_tx_hash` únicos: no se cobra doble. `hold_expires_at`: lo no pagado vence. Solo `confirmed` entra a la rotación. |
| `AdEvent` | Impresiones y clics por placement. | `dedupe_key` = sha256(booking + tipo + usuario + día) único: cuenta una vez por usuario, anuncio y día. |

Si algún día se define `capacity_per_day`, la reserva bloquea la fila del placement (`SELECT ... FOR UPDATE`) y cuenta los días ocupados antes de insertar.

## 2. Campaign y dinero

| Tabla | Para qué | Garantías |
|---|---|---|
| `Campaign` | Campaña de un local: presupuesto (bucket USDC), emisor, fechas, reglas de pago. | La cuota del anuncio no vive aquí (es un `AdBooking`). Estados: `draft → awaiting_funding → active → closed → reconciled → pending_approval → approved → paid`, más `blocked` y `cancelled`. `(admin_id, idempotency_key)` único (migración `20261214120000_backend2_campaign_create`); un anuncio comprado con el campaign se enlaza con `AdBooking.campaign_id`. |
| `CampaignLedgerEntry` | Cada movimiento del campaign. | Solo se agregan filas. `idempotency_key` único. Una corrección es un `adjustment`. |
| `CampaignReconciliation` | Principal, comisiones, rendimiento realizado y faltante al cierre. | Uno por campaign. `shortfall > 0` o retiro pendiente ⇒ `blocked`. |

## 3. Snapshot y payouts

| Tabla | Para qué | Garantías |
|---|---|---|
| `CampaignSnapshot` | Elegibles y montos congelados al cierre. | Uno por campaign. No se crea antes de `end_day`. Lo aprueba el comercio desde el panel admin. `entries_hash` detecta cambios. |
| `CampaignSnapshotEntry` | Un elegible con sus visitas, puntaje y monto. | `(snapshot_id, user_id)` único. Visita calificada = `Charge` con `status = credited` en ese local, una por día local. Otro local cuenta cero. |
| `CampaignPayout` | Pago a un cliente o al comercio. | Solo se crea desde un snapshot `approved`. `idempotency_key` y `tx_hash` únicos. |

## 4. Opt-in, cupones e inbox

| Tabla | Para qué | Garantías |
|---|---|---|
| `PromoOptIn` | El cliente acepta o rechaza promociones de un local. | `(user_id, establishment_id)` único. |
| `InactivityEpisode` | 15 días completos sin visita en un local. | `(user_id, establishment_id, last_visit_day)` único: un episodio, un cupón. Una visita nueva abre otro episodio. |
| `Coupon` | Cupón con vencimiento. | `episode_id` y `code` únicos. Un solo uso: el canje cambia `issued → redeemed` con `UPDATE ... WHERE status = 'issued'`. |
| `InboxMessage` | Bandeja del cliente. | `coupon_id` único: un cupón llega una vez. |
| `JobRun` | Corridas del job diario. | `(job_name, run_day)` único: no corre dos veces el mismo día. |

## Aplicar la migración

- Local: `docker compose up -d db` y `npx prisma migrate deploy`.
- Hostinger: solo `npx prisma migrate deploy`, nunca `migrate dev` (ver Gotchas en `CLAUDE.md`). Revisar a qué apunta `DATABASE_URL` antes.
