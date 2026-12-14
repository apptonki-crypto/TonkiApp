# Backend 2 — reserva de anuncios

13 de diciembre de 2026. API para que un negocio elija fechas y reserve un anuncio en la tira patrocinada, pagando con XLM de testnet (crédito de prueba). Tablas en [`BACKEND2_ESQUEMA.md`](./BACKEND2_ESQUEMA.md). Lógica en `src/lib/ads/`, rutas en `app/api/admin/ads/`.

## Quién puede comprar

Cualquier negocio activo (`User.type = admin`) con un local. **No exige membresía**: las rutas usan `requireActiveAdminSession`, no `requireActiveMemberAdminSession`. Los anuncios se compran por cantidad: cada uno es una reserva con su propio pago, y un negocio puede tener varios, incluso en las mismas fechas.

## Flujo

1. `GET /api/admin/ads/placements`: espacios activos y precio por día.
2. `GET /api/admin/ads/availability?placement=feed_sponsored_strip&from=AAAA-MM-DD&to=AAAA-MM-DD`: por día, precio, reservas que lo ocupan, capacidad (`null` = sin límite) y si se puede reservar. Máximo 120 días por consulta.
3. `POST /api/admin/ads/bookings` con `start_day`, `end_day`, `title`, `idempotency_key` y opcionales `placement_code`, `establishment_id` (local de la franquicia; si falta, el primero), `target_type` (`establishment | post`), `target_post_id`, `image_url`. Responde `201` con `booking` e `intent` (destino, memo, monto, activo, vence en 30 min). Si la llave ya existía responde `200` con la misma reserva.
4. El negocio firma el pago con Pollar (igual que la membresía).
5. `POST /api/admin/ads/bookings/[bookingId]/settle` con `{ tx_hash }`: verifica en Horizon y confirma. `202 { retry: true }` si la red aún no la ve.
6. `GET /api/admin/ads/bookings`: mis reservas con su estado real.

## Reglas

| Regla | Valor |
|---|---|
| Inicio | Desde hoy (hora de la Ciudad de México) hasta 90 días adelante |
| Duración | 1 a 30 días, inclusive |
| Precio | `AdPlacement.price_per_day` × días, congelado al reservar. Inicial: 1 XLM por día (migración `20261213130000_backend2_ad_placement_seed`). Se cambia con un `UPDATE`, sin tocar código |
| Apartado sin pagar | 30 min. Después cuenta como `expired`: no ocupa lugar y no se muestra |
| Pago tardío | Si llega un pago válido después del apartado, se confirma igual (con límite de lugares, solo si aún hay lugar) |
| Quién cobra | `ADS_WALLET_ADDRESS`; si falta, `MEMBERSHIP_WALLET_ADDRESS`. Nunca la wallet del negocio |
| La oferta | Si `target_type = post`, la publicación tiene que ser del mismo negocio |

## Criterios de aceptación y cómo se cumplen

| Criterio | Cómo |
|---|---|
| Elegir fechas y reservar con crédito de prueba | Calendario + reserva + pago en XLM verificado en Horizon |
| La concurrencia no sobrevende ni cobra doble | `(admin_id, idempotency_key)` único: un doble clic devuelve la misma reserva. `pay_tx_hash` único y confirmación con `UPDATE ... WHERE status IN (awaiting_payment, expired) AND pay_tx_hash IS NULL`: un pago confirma una sola reserva y una reserva se paga una vez. Con `capacity_per_day`, la compra bloquea la fila del placement (`SELECT ... FOR UPDATE`) antes de contar |
| Reservas sin pagar o vencidas no se muestran | Solo `confirmed` sale en `listLiveAds`. Una sin pagar con el apartado vencido se reporta como `expired` al leer (sin escribir) y deja de ocupar lugar; `expireStaleBookings` la marca en la base desde un job |
| Reserva confirmada aparece dentro de sus fechas | `listLiveAds(placement, día)` = `confirmed` y `start_day ≤ día ≤ end_day`. La usará la tira patrocinada |

## Pruebas

```bash
npx vitest run src/lib/ads app/api/admin/ads   # unitarias con mocks
npm run ads:concurrency                         # contra MySQL local (docker compose up -d db)
```

`ads:concurrency` lanza 20 peticiones a la vez contra la lógica real y revisa la base. Horizon se simula. Crea y borra sus propios datos. Se niega a correr si `DATABASE_URL` no apunta a localhost. Resultado del 13 de diciembre:

```
OK   Misma llave × 20: 1 fila(s), 1 id(s) distintos
OK   Sin límite: 20 compras: 20 creadas
OK   Con límite 3, 20 a la vez: 3 creadas, 17 rechazadas (409), 3 en la base
OK   Mismo pago confirmado × 20: 20 éxitos, estado confirmed
OK   Un hash, dos reservas: 1 reserva con ese hash; respuestas 409, 200
OK   Confirmadas dentro de sus fechas: antes 0, primer día 2, último día 2, después 0
```

## Pendiente

- Probar un pago real en testnet con una sesión de Pollar.
- La tira patrocinada (rotación y tracking) es la tarea 3.
