# Backend 2 — job diario de reactivación y cupones

Tarea 7. Un cliente que ya visitó una tienda, que aceptó promociones de esa tienda y que lleva 15 días completos sin volver recibe un cupón con vencimiento en su inbox. Un cupón por episodio y de un solo uso.

## Endpoints

| Método | Ruta | Quién | Qué hace |
| --- | --- | --- | --- |
| `POST` | `/api/promos/opt-in` | Cliente | `{ establishment_id, opted_in }`: acepta o rechaza promociones de un local. |
| `GET` | `/api/inbox` | Cliente | Mensajes del inbox con su cupón (código, beneficio, vencimiento, estado). |
| `POST` | `/api/inbox/[messageId]/read` | Cliente | Marca un mensaje como leído. |
| `POST` | `/api/coupons/redeem` | Negocio (con membresía) o mesero | `{ code }`: canjea el cupón en el local. |
| `GET`/`POST` | `/api/internal/coupons/reactivation` | Scheduler | Corre el job del día. Bearer `CRON_SECRET` (503 si falta, 401 si no coincide). |

Lógica en `src/lib/coupons/`.

## Reglas

- **Visita** a una tienda: check-in ese día o cargo `credited` reclamado por el cliente ahí (día CDMX de `pay_confirmed_at`, o `updated_at`). Otra tienda no cuenta.
- **Días completos sin visita**: los días entre la última visita y hoy, sin contar ninguno de los dos. Última visita el 1: el 16 lleva 14 (sin cupón), el 17 lleva 15 (un cupón).
- Solo clientes activos (`type = "user"`) con `PromoOptIn.opted_in = true` para esa tienda.
- **Episodio** = (cliente, tienda, día de la última visita). `InactivityEpisode` es único por esas tres columnas y `Coupon.episode_id` es único: un cupón por episodio aunque pasen 40 días. Una visita nueva cambia la última visita y abre otro reloj.
- Cada cupón se emite en su propia transacción, que vuelve a revisar el opt-in y la última visita: **nada tras opt-out** y nada si el cliente volvió entre la lectura y la emisión.
- **Sin duplicados al reintentar**: `JobRun (job_name, run_day)` evita repetir un día ya terminado; si una corrida quedó `failed` o `running`, se reintenta y las llaves únicas impiden duplicar episodios, cupones o mensajes.
- **Un solo uso**: el canje es `UPDATE ... WHERE status = 'issued' AND expires_at > now`; 20 canjes a la vez dan 1 éxito. El negocio solo canjea cupones de sus locales y un mesero solo de su local.
- El job también marca `expired` los cupones vencidos.
- Las últimas visitas se leen tienda por tienda y en bloques de 1 000 clientes: ninguna consulta cruza todos los clientes con todas las tiendas ni rebasa el límite de parámetros de MySQL.

## Configuración (pendiente de confirmar con el PM)

La tarjeta no define la vigencia ni el beneficio. Backend 2 **propone**, y el PM debe confirmar o cambiar:

- `REACTIVATION_COUPON_DAYS`: vigencia en días (1 a 90). Por defecto 7.
- `REACTIVATION_COUPON_BENEFIT`: texto del beneficio. Por defecto "10% de descuento en tu próxima visita".

## Pruebas (14 de diciembre)

`npm run coupons:check` corre contra MySQL local (se niega si `DATABASE_URL` no es localhost) y deja la base limpia:

```
OK   Día 14 sin cupón: 0 cupón(es) con 14 días completos sin visita
OK   Día 15 un cupón: 1 cupón(es) issued, 1 mensaje(s) en el inbox
OK   Sin duplicados al reintentar: 1 cupón(es), 1 episodio(s), 1 mensaje(s)
OK   Nada tras opt-out: con opt-out 0, sin opt-in 0
OK   Otra tienda no cuenta: 0 cupón(es)
OK   Canje de otro negocio: 404 Ese cupón no existe.
OK   Cupón de un solo uso: 20 a la vez: 1 ok, 19 con 409; luego 409 Ese cupón ya se usó.
OK   Cupón vencido: 409 Ese cupón ya venció.
OK   Nueva visita reinicia el reloj: con 14 días completos 1 cupón(es); con 15 2 cupón(es), 2 episodio(s)
```

## Pendiente

- Programar el job una vez al día (`CRON_SECRET`) en el servidor.
- Pantallas de opt-in, inbox y canje (Frontend).
- Confirmar con el PM la vigencia y el beneficio del cupón.
