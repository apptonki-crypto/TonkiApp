# Backend 2 — campaigns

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

## Tarea 5: conciliación del ledger

Al terminar un campaign (`end_day` ya pasó, hora CDMX) se concilia su ledger contra lo que debería haber. Lógica en `src/lib/campaigns/reconcile-math.ts` (cálculo puro), `reconcile.ts` (BD) y `payable.ts` (guard del pago).

### Endpoints

| Ruta | Quién | Qué hace |
|---|---|---|
| `POST /api/admin/campaigns/[campaignId]/reconcile` | Negocio con membresía | Concilia uno de sus campaigns. Se puede repetir: con el mismo ledger da el mismo resultado, y un `blocked` corregido pasa a `reconciled` |
| `GET` o `POST /api/internal/campaigns/reconcile` | Job (`Authorization: Bearer $CRON_SECRET`) | Concilia los `active`/`closed` que ya terminaron, hasta 200 por corrida, uno por uno. Responde `checked`, `reconciled`, `blocked`, `failed`. Sin `CRON_SECRET` responde 503 |

`GET /api/admin/campaigns/[id]` ahora incluye `reconciliation` y `blocked_reason`.

### Cálculo

Solo cuentan las filas `confirmed` del mismo USDC y emisor del campaign. Signo: + entra a la wallet de Tonki del campaign, − sale. `realized_yield` lo escribe Backend 1 y es un dato, no un movimiento.

| Concepto | Fórmula |
|---|---|
| principal | Σ deposit |
| fees | Σ \|fee\| |
| realized_yield | Σ realized_yield (con signo) |
| actual_amount | principal − Σ\|supply\| + Σ\|withdraw\| − fees + ajustes |
| expected_amount | principal + realized_yield − fees + ajustes |
| shortfall | max(0, expected − actual) |
| net_yield | realized_yield − fees |

Ejemplo: depósito 100, supply −100, withdraw +105, fee −1, rendimiento +5 → actual 104 = expected 104, faltante 0, rendimiento neto 4.

### Qué bloquea (`status = blocked`, motivo en `blocked_reason`)

1. Un retiro de Blend pendiente.
2. Faltante (`shortfall > 0`), por ejemplo dinero que sigue en Blend o rendimiento reportado que no llegó.
3. Sin depósitos confirmados.
4. Movimientos en otro activo o emisor.
5. Un depósito con monto negativo.
6. Pagos registrados antes de conciliar.

Un excedente no bloquea.

### Faltante o retiro pendiente bloquea el pago

`assertCampaignPayable(campaignId)` es el guard que el pago (tarea 6) debe llamar antes de crear o enviar payouts. Responde 409 si falta conciliar, si la conciliación está bloqueada, tiene faltante o retiro pendiente, si **en ese momento** hay un retiro pendiente en el ledger, o si el campaign no está en `reconciled`, `pending_approval` o `approved`.

### Concurrencia

Cada conciliación corre en una transacción con `SELECT ... FOR UPDATE` sobre el campaign y guarda con `upsert` (un registro por campaign).

### Pruebas (14 de diciembre)

`npm run campaigns:check` agrega 4 comprobaciones contra MySQL local:

```
OK   Conciliación cuadra: ok/reconciled, faltante 0.0000000, rendimiento neto 8.0000000, pagable true
OK   Faltante bloquea el pago: blocked/blocked, faltante 5.0000000, pago 409
OK   Retiro pendiente bloquea: blocked, motivo "Hay un retiro pendiente de Blend.", pago 409
OK   Conciliar × 20: 20/20 ok, 1 fila(s) de conciliación
```

### Pendiente

- Programar el job (`CRON_SECRET`) en el servidor.
- Que Backend 1 escriba las filas `supply`, `withdraw`, `fee` y `realized_yield` con la convención de signo de arriba. Hecho para `supply`, `withdraw` y `realized_yield` (tarjetas #4 y #5, ver [`CAMPAIGN_BLEND.md`](./CAMPAIGN_BLEND.md)); `fee` sigue pendiente.

## Tarea 6: snapshot de elegibles y aprobación del comercio

### Endpoints

| Método | Ruta | Qué hace |
| --- | --- | --- |
| `GET` | `/api/admin/campaigns/[id]/snapshot` | Snapshot congelado con sus elegibles y montos. |
| `POST` | `/api/admin/campaigns/[id]/snapshot` | Congela elegibles y montos al cierre (201 la primera vez, 200 si ya existía). |
| `POST` | `/api/admin/campaigns/[id]/snapshot/approve` | El comercio aprueba con `{ "entries_hash": "..." }`, el hash que vio. |

Exigen sesión de negocio con membresía (402 sin ella) y solo ven campaigns propios (404 si no).

### Ranking de loyalty reutilizado

`src/lib/loyalty/ranking.ts` (`rankLoyalty`) es el mismo ranking del airdrop: puntaje por criterio (`tonkis`, `visits`, `spent`) y desempate estable (visitas, Tonkis, `user_id`). El airdrop ahora lo usa también, sin cambiar su resultado.

### Qué cuenta como visita

- Un `Charge` en `credited` reclamado por el cliente, en **el local del campaign**: otra tienda, aunque sea del mismo negocio, cuenta cero.
- Fecha de la visita: `pay_confirmed_at` (o `updated_at` si no hay), en día local CDMX, entre `start_day` y `end_day`.
- Dos compras el mismo día local cuentan **una** visita; Tonkis y pesos sí se suman.
- Elegible: cliente activo con wallet y `qualified_visits >= min_qualified_visits`. Entran los primeros `max_winners`.

### Montos

- Clientes: `principal + min(0, net_yield)` (si el rendimiento neto es negativo, lo absorbe el pool de clientes). Comercio: `max(0, net_yield)`.
- Reparto proporcional al puntaje, truncado a 7 decimales; el polvo va al rank 1. La suma es exactamente el total de clientes.
- Sin elegibles, todo va al comercio.

### Congelado

- Requiere que el campaign esté `reconciled` con conciliación `ok` (tarea 5).
- **Cierre anticipado rechazado**: antes de que termine `end_day` responde 409.
- Una vez congelado no se recalcula: repetir devuelve el mismo snapshot. El campaign pasa a `pending_approval`.
- `entries_hash` = sha256 de las filas en orden de rank; cualquier cambio en una fila lo rompe.

### Distribución no autorizada rechazada

- Aprobar: solo el negocio dueño, con el `entries_hash` que vio; se recalcula el hash de las filas guardadas y se vuelve a revisar `assertCampaignPayable` (faltante o retiro pendiente bloquea). Snapshot y campaign pasan a `approved`.
- `assertDistributionAuthorized(campaignId)` (`src/lib/campaigns/distribution.ts`) es el guard que el envío de payouts **debe** llamar: campaign y snapshot aprobados por el dueño, hash intacto, suma de montos igual al total y campaign pagable. Si no, 409 "Distribución no autorizada: ...".

### Pruebas (14 de diciembre)

`npm run campaigns:check` agrega comprobaciones contra MySQL local:

```
OK   Cierre anticipado rechazado: 409
OK   Conciliación del cierre: ok
OK   Elegibles congelados: 2 elegible(s), visitas c1=2 c2=1, clientes 100.0000000, comercio 3.0000000, suma 100.0000000
OK   Congelado no cambia: created false, mismo id true
OK   Aprobación no autorizada: otro negocio 404, hash incorrecto 409, distribución sin aprobar 409
OK   Aprobado por el comercio: estado approved, distribución autorizada
OK   Alteración detectada: 409 Distribución no autorizada: los elegibles no coinciden con el snapshot aprobado.
```

### Pendiente

- Confirmar con producto el reparto del rendimiento (negativo a clientes, positivo al comercio).
- El envío de payouts está hecho (tarjeta #6) y llama `assertDistributionAuthorized` antes de preparar y antes de cada envío: ver [`CAMPAIGN_PAGOS.md`](./CAMPAIGN_PAGOS.md).

## Pendiente (tarea 4)

- Depositar el presupuesto (pasar a `active`): hecho en la tarjeta #3, ver [`CAMPAIGN_FONDEO.md`](./CAMPAIGN_FONDEO.md). El supply y withdraw de Blend (tarjetas #4 y #5) están en [`CAMPAIGN_BLEND.md`](./CAMPAIGN_BLEND.md).
- Confirmar si crear campaigns debe exigir membresía.
