# Despliegue a producción

Lista para subir esta versión (rama `Sprint3-Pollar-integration`) a Hostinger. Seguir en orden.

## 1. Verificación local (ya pasa)

```bash
npx tsc --noEmit   # sin errores
npm run lint       # 0 errores (quedan advertencias de <img> y variables sin usar)
npm test           # 413 pruebas en verde
npm run build      # compila; solo /, /login y /presentacion son estáticas
```

## 2. Base de datos

Hay tres migraciones nuevas: `20261206130000_post_view`, `20261206140000_membership` y `20261206150000_user_email_unique`.

1. Respaldar la base de Hostinger antes de tocarla.
2. `20261206150000_user_email_unique` crea un índice único en `User.email` y **falla si hay correos repetidos**. Antes de migrar:
   ```bash
   npx vite-node scripts/merge-duplicate-users.ts          # simulación: lista duplicados
   npx vite-node scripts/merge-duplicate-users.ts --apply  # fusiona
   ```
   MySQL compara sin distinguir mayúsculas, así que `Ana@x.com` y `ana@x.com` también chocan (el script ya los agrupa así).
3. Aplicar con `npx prisma migrate deploy` (nunca `migrate dev` contra Hostinger; ver el final de `COBROS_POLLAR_TECNICO.md`).

   Además de las tres de arriba, aplica las que falten de Backend 2, Blend y `20261231120000_align_schema` (permite `NULL` en teléfono y horario, y guarda el horario como texto; no borra datos). Revisar antes con `npx prisma migrate status`: las cuatro de agosto (`20260804140000` a `20260811210000`) deben salir como ya aplicadas. Si alguna sale pendiente, detenerse y revisar.
   Prisma puede avisar que `20260714240000` y `20261011141000` cambiaron después de aplicarse. Es esperado: se editaron para que corran en una base vacía. No hacer `migrate reset`.

Confirmar a qué base apunta `DATABASE_URL` antes de cada comando: el `.env` local apunta hoy a Hostinger.

## 3. Variables de entorno del servidor

`.env.local` no se sube. En el servidor deben estar:

| Variable | Valor esperado |
|---|---|
| `DATABASE_URL`, `AUTH_SECRET` (≥ 32 caracteres) | las de producción |
| `APP_URL` | `https://tonki.io` |
| `NEXT_PUBLIC_POLLAR_PUBLISHABLE_KEY`, `POLLAR_SECRET_KEY` | llaves de la app Pollar **Tonki (mainnet)** |
| `NEXT_PUBLIC_POLLAR_NETWORK` | `mainnet` |
| `MEMBERSHIP_WALLET_ADDRESS` | wallet de Tonki que cobra la membresía |
| `PAYMENT_ASSETS` | `native,USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` |
| `CRON_SECRET` | si corre el worker de dinámicas |
| `DYNAMICS_CHAIN_MODE` | `off` (valor actual) |

Las variables `NEXT_PUBLIC_*` se fijan en el build: cambiarlas exige volver a compilar.

Horizon y la red del airdrop siguen a `NEXT_PUBLIC_POLLAR_NETWORK` si no se define `HORIZON_URL` / `STELLAR_AIRDROP_NETWORK`.

## 4. Estado revisado (2026-12-06)

- App Pollar "Tonki" mainnet: lista (llaves, 2 dominios, créditos, trustlines).
- `MEMBERSHIP_WALLET_ADDRESS` existe en mainnet y tiene trustline de USDC de Circle.

## 5. Después de subir

1. Entrar como negocio: el header admin muestra wallet y membresía sin error.
2. Pagar una membresía con un monto real pequeño y ver que se activa.
3. Crear un cobro, pagarlo desde otra cuenta y confirmar que se acreditan Tonkis.
4. Abrir `/admin/airdrop` y `/admin/airdrop/configure` sin membresía: deben redirigir a la membresía.
