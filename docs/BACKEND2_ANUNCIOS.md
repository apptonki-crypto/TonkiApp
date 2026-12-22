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

## Tarea 3: rotación y tracking

### Endpoints

| Ruta | Quién | Qué hace |
|---|---|---|
| `GET /api/ads/strip?placement=feed_sponsored_strip&limit=10` | Cualquier cuenta activa (como el feed) | Anuncios elegibles de hoy, ya rotados para este usuario. `limit` 1–20. Responde `day`, `total` y `ads` (título, imagen o avatar del local, local, y `target`: el local o una oferta). `Cache-Control: private, no-store` |
| `POST /api/ads/events` | Cualquier cuenta activa | `{ events: [{ booking_id, type: "impression" \| "click" }] }`, hasta 20 por lote. Responde `recorded`, `duplicates`, `ignored` |
| `GET /api/admin/ads/stats?from=&to=` | Negocio | Impresiones, clics y CTR de sus anuncios confirmados, por placement y por reserva. Un anuncio sin eventos sale en 0 |

La tira no registra impresiones al cargarse. La app manda la impresión a `/api/ads/events` cuando el anuncio se ve, y el clic cuando se toca.

### Rotación

Cada anuncio recibe un puntaje sha256(usuario | día | reserva) y la tira se ordena por él (`src/lib/ads/rotation.ts`). `limit` recorta después de rotar.
- **Justa:** entre todos los usuarios, cada anuncio confirmado queda primero con la misma probabilidad, pague cuando pague.
- **Estable:** el mismo usuario ve el mismo orden todo el día.
- **Sin estado:** no guarda contadores ni escribe en la base.

### Caché de la tira

La lista de anuncios vivos de un placement es la misma para todos los usuarios, así que `loadStrip` la guarda 30 s por proceso (`LIVE_ADS_CACHE_MS`): muchas cargas del feed hacen una consulta en vez de una por usuario. Un anuncio recién confirmado o cancelado tarda hasta 30 s en aparecer o salir. El día va en la llave, así que a medianoche se vuelve a leer. Los eventos se validan siempre contra la base.

### Qué cuenta como evento

- **Elegible:** el anuncio está confirmado, vigente hoy (CDMX), en un placement activo y dentro de los primeros 20 de la tira rotada de ese usuario. Mandar ids de otros anuncios no infla nada.
- **Clic:** un clic sin impresión guarda también la impresión, así que el CTR nunca pasa de 1.
- **Quién no cuenta:** el negocio dueño y sus meseros activos.
- **Dedup:** `dedupe_key` = sha256(reserva | tipo | usuario | día), único en `AdEvent`, insertado con `createMany({ skipDuplicates })` (`INSERT IGNORE`). Una impresión y un clic por usuario, anuncio y día; repetir el envío es seguro.
- **Corte de día:** una tira cargada a las 23:59 cuyo evento llega a las 00:00 cuenta para el día nuevo, o se ignora si el anuncio terminó ayer.

### Criterios de aceptación

| Criterio | Cómo |
|---|---|
| Endpoint de anuncios elegibles para la tira patrocinada | `GET /api/ads/strip`: solo confirmadas dentro de sus fechas, rotadas por usuario y día |
| Impresiones y clics registrados por placement | `AdEvent` guarda `placement_id`, `establishment_id` y día, tomados de la reserva (no del cliente). `GET /api/admin/ads/stats` los suma por placement y por reserva |
| Eventos repetidos deduplicados | Índice único `dedupe_key` + `INSERT IGNORE`; repetidos en el mismo lote se colapsan antes |

### Pruebas (14 de diciembre)

`npm run ads:concurrency` agrega 4 comprobaciones contra MySQL local:

```
OK   Tira: solo elegibles: confirmada sí, sin pagar no
OK   Impresión × 40 a la vez: 1 impresión, 1 clic en la base; 1 guardada(s) entre 20 peticiones
OK   No cuentan: propio negocio ni sin pagar: propio ignorado, sin pagar ignorado
OK   Métricas por placement: reserva 1/1, placement 1/1, CTR 1
```

### Pendiente

- Rate limit en `/api/ads/events`: el repo no tiene uno todavía.
- La tira en la app (Frontend) consume `GET /api/ads/strip` y manda los eventos.
