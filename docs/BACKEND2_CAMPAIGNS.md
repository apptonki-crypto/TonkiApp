# Backend 2 — crear campaign

14 de diciembre de 2026. Un negocio crea un campaign de recompensas para uno de sus locales: presupuesto en USDC, fechas y reglas de pago. La cuota de un anuncio va por separado. Tablas en [`BACKEND2_ESQUEMA.md`](./BACKEND2_ESQUEMA.md). Lógica en `src/lib/campaigns/`, rutas en `app/api/admin/campaigns/`.

## Quién

Un negocio activo **con membresía vigente** (`requireActiveMemberAdminSession`, 402 sin ella), igual que el airdrop. Comprar solo un anuncio sigue sin exigir membresía.

## Endpoints

| Ruta | Qué hace |
|---|---|
| `POST /api/admin/campaigns` | Crea el campaign. `201` si se creó, `200` si la `idempotency_key` ya existía (mismo campaign) |
| `GET /api/admin/campaigns` | Mis campaigns con su fondeo, recientes primero (hasta 100) |
| `GET /api/admin/campaigns/[campaignId]` | Uno, con su fondeo. `404` si es de otro negocio |

### Cuerpo de `POST`

| Campo | Regla |
|---|---|
| `name` | 1–150 caracteres |
| `establishment_id` | Tienda: local del negocio. Si falta, el primero |
| `budget_amount` | Texto o número, hasta 7 decimales. De 1 a 1,000,000. Con `max_winners` ganadores, a cada uno le toca al menos 0.01 |
| `asset_code`, `asset_issuer` | Opcionales. Si vienen, tienen que ser los de Tonki; si no, `400` (no se corrigen en silencio) |
| `start_day`, `end_day` | AAAA-MM-DD (hora CDMX). Desde hoy, hasta 90 días adelante, máximo 90 días de duración |
| `criteria` | `visits` (predeterminado), `tonkis` o `spent`, como el airdrop |
| `max_winners` | 1–1000 |
| `min_qualified_visits` | Al menos 1 y no más que los días del campaign (una visita calificada por día) |
| `merchant_wallet` | A dónde va el rendimiento neto. Si falta, la wallet del negocio. Se revisa en Horizon que exista y tenga línea de confianza para el USDC |
| `idempotency_key` | 8–60 caracteres `[A-Za-z0-9_-]` |
| `ad` | Opcional: `{ title, start_day?, end_day?, image_url?, target_type?, target_post_id? }`. Fechas dentro del campaign (por defecto, las mismas) |

El campaign queda en `awaiting_funding`: reglas completas, falta depositar el presupuesto.

## Activo y emisor

`CAMPAIGN_ASSET` (`USDC:ISSUER`) fija el activo del bucket de recompensas. Si falta, se usa el primer activo no nativo de `PAYMENT_ASSETS`. Sin ninguno, crear responde `503`. El emisor se guarda en `Campaign.asset_issuer`, y al calcular el fondeo solo cuentan los depósitos de ese mismo código y emisor: un USDC de otro emisor no es el mismo dinero.

## Cuota del anuncio separada del USDC de recompensas

- Si viene `ad`, se crea una `AdBooking` con `campaign_id` (columna nueva, opcional). Tiene su propio pago a Tonki, en el activo del placement (XLM en testnet), su apartado de 30 min y su `settle` normal (`/api/admin/ads/bookings/[id]/settle`).
- La cuota **no** se descuenta de `budget_amount` ni entra al ledger del campaign.
- La respuesta muestra las dos cuentas por separado y nunca las suma:
  - `funding.rewards`: `budget`, `deposited`, `missing`, `asset_code`, `asset_issuer`, `network`.
  - `funding.ad_fees`: una fila por anuncio con su monto, activo y estado.
- Si el anuncio falla (por ejemplo, sin lugar), el campaign se crea igual y la respuesta trae `ad: { ok: false, status, error }`. Reintentar con la misma `idempotency_key` reintenta solo el anuncio, con la llave derivada `<llave>-ad`.

## Migración

`20261214120000_backend2_campaign_create` (solo agrega):
- `Campaign.idempotency_key` + único `(admin_id, idempotency_key)`.
- `AdBooking.campaign_id` (nulo, FK a `Campaign` con `ON DELETE SET NULL`, índice).

## Pruebas

```bash
npx vitest run src/lib/campaigns app/api/admin/campaigns
npm run campaigns:check      # contra MySQL local
```

Resultado del 14 de diciembre:

```
OK   Misma llave × 20: 1 fila(s), 1 id(s), 1 creado(s)
OK   Datos guardados: presupuesto 250.5000000 USDC, emisor correcto, estado awaiting_funding
OK   Otro emisor rechazado: 400
OK   Cuota del anuncio aparte: 1 anuncio(s) de 3.0000000 XLM; presupuesto 250.5000000 USDC; 0 movimientos en el ledger
```

## Pendiente

- Depositar el presupuesto (pasar a `active`) es del flujo de fondeo y Blend (Backend 1).
- Confirmar si crear campaigns debe exigir membresía.
