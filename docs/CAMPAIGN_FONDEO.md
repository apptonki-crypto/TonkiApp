# Fondeo del campaign con test-USDC

Tarjeta #3 del sprint Instaward (Backend 1). 22 de diciembre de 2026. Lógica en `src/lib/campaigns/deposit.ts` y `deposit-scan.ts`.

Un campaign se crea en `awaiting_funding` (ver [`BACKEND2_CAMPAIGNS.md`](./BACKEND2_CAMPAIGNS.md)). Para activarlo, el negocio transfiere el presupuesto en USDC a la **wallet de campaigns de Tonki** con el **memo de su campaign**. Detectar el depósito es verificarlo en Horizon y escribirlo en el ledger como `deposit` confirmado, con red y hash.

## Cómo se deposita

| Dato | Valor |
|---|---|
| Destino | `CAMPAIGN_WALLET_ADDRESS`: una sola wallet de Tonki para todos los campaigns. Es la que después hace el supply a Blend (tarjeta #4) |
| Memo | De texto, `cmp-` + 24 hex = 28 bytes. Sale de `campaignDepositMemo(campaign_id)` (sha256): no necesita columna nueva y no se adivina sin el id |
| Activo | El USDC del campaign, con su emisor. En testnet, el de Blend: `USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56` (ver [`BLEND_TESTNET_GO_NOGO.md`](./BLEND_TESTNET_GO_NOGO.md)) |
| Monto | Libre. Se permiten depósitos parciales; cada transferencia es una fila del ledger |

## Endpoints

| Ruta | Quién | Qué hace |
|---|---|---|
| `GET /api/admin/campaigns/[id]/deposits` | Negocio con membresía | Destino, memo, activo, presupuesto, depositado, faltante y estado. Lo que la app necesita para armar la transferencia |
| `POST /api/admin/campaigns/[id]/deposits` | Negocio con membresía | Body `{ tx_hash }`. Verifica y registra. `201` nuevo, `200` si ya estaba, `202` con `retry` si la red aún no la confirma |
| `GET` o `POST /api/internal/campaigns/deposits` | Job (`Authorization: Bearer $CRON_SECRET`) | Revisa los últimos 200 pagos de la wallet y registra los que traen memo de un campaign que acepta fondeo. Responde `scanned`, `matched`, `unmatched`, `recorded`, `already`, `failed`. `unmatched` = pagos con memo `cmp-` de un campaign que ya no acepta fondeo: quedan en el log para revisarlos y devolverlos. Conviene cada minuto |

Las dos vías pasan por `recordCampaignDeposit`, así que se comportan igual.

## Qué cuenta y qué no

Cuenta una transferencia **exitosa** con el memo del campaign que envía el **USDC del campaign** (mismo código y emisor) a la wallet de campaigns. Cualquiera puede fondear: lo que ata el dinero al campaign es el memo, no quién paga.

| Caso | Resultado |
|---|---|
| Memo de otro campaign | `402`. Si ese otro campaign acepta fondeo, el job se lo asigna a él |
| XLM u otro USDC (otro emisor) | `402`, no es el mismo dinero |
| Transacción fallida | `402` |
| Aún no confirmada | `202` con `retry: true` |
| Hash ya registrado en este campaign | `200`, `recorded: false` (idempotente, ni siquiera consulta la red) |
| Hash ya registrado en otro campaign | `409` |
| Campaign que ya no está en `awaiting_funding` o `active` | `409`. Ese dinero se devuelve a mano |
| Sin `CAMPAIGN_WALLET_ADDRESS` | `503` |

## Garantías

- **Una transacción cuenta una vez en todo el sistema.** `idempotency_key = deposit:<hash>` es único en la BD: dos detecciones a la vez (negocio y job, o 10 reintentos) dejan una fila.
- **Activación sin carreras.** El registro corre en una transacción con `SELECT ... FOR UPDATE` sobre el campaign: al sumar, cada depósito ve los anteriores. Si el total cubre el presupuesto, `awaiting_funding → active` (cambio condicional).
- **Nunca entra a un ledger conciliado.** La conciliación toma el mismo candado. Dentro de la transacción se vuelve a leer el estado: si mientras se verificaba en Horizon el campaign se concilió o canceló, el depósito responde `409` y no se escribe.
- **Nunca confía en el cliente.** Monto, activo, destino y memo salen de Horizon (`verifyPaymentOnChain`, el mismo verificador de cobros y anuncios).
- **Fila del ledger:** `kind = deposit`, `status = confirmed`, monto pagado, `asset_code`, `asset_issuer`, `network` del campaign y `tx_hash`. La vista de fondeo de Backend 2 (`funding.rewards.deposited/missing`) la toma sin cambios.

## Límite conocido

El job revisa solo la página más reciente (200 pagos). Si entre dos corridas llegan más de 200 pagos a la wallet, los más viejos no se detectan solos; el negocio todavía puede registrarlos con `POST .../deposits`. Con el job cada minuto no debería pasar en el piloto.

## Pruebas

```bash
npx vitest run src/lib/campaigns/deposit   # 16 pruebas unitarias
npm run campaigns:deposit-check            # MySQL local + testnet real
```

`campaigns:deposit-check` crea dos cuentas desechables de testnet (wallet de Tonki con trustline al USDC de Blend y un negocio fondeado con el faucet de Blend), hace transferencias reales y borra sus filas al terminar. Resultado del 22 de diciembre:

```
OK   Depósito por hash: +40.0000000, depositado 40.0000000, falta 60.0000000, estado awaiting_funding
OK   Ledger con red y hash: deposit/confirmed, red testnet, hash 81c7d6b7c845…, emisor GATALTGT…
OK   Mismo hash × 10: 1 fila(s), 10/10 ok
OK   Hash usado en otro campaign: 409 Esta transferencia ya se registró en otro campaign.
OK   Memo de otro campaign: 402 La transferencia no trae el memo de este campaign.
OK   XLM no cuenta como fondeo: 402 La transferencia no envió el USDC del campaign a la wallet de Tonki.
OK   Job detecta depósitos sin hash: revisados 5, con memo 3, nuevos 2, ya estaban 1, fallos 0
OK   Presupuesto cubierto → active: estado active
OK   Job repetido: nuevos 0, filas totales 3
OK   Campaign cancelado: sin ledger, job avisa: 409, filas 0, sin campaign abierto 1
10/10 comprobaciones OK
```

## Pendiente

- Crear la wallet de campaigns de testnet en staging (tarjeta #2), con trustline al USDC de Blend, y definir `CAMPAIGN_WALLET_ADDRESS`. Su llave secreta la necesitará la tarjeta #4 para el supply; no va en el repo.
- Programar el job `/api/internal/campaigns/deposits` en el servidor.
- Pantalla de fondeo en móvil (tarjeta #17, Daniel): usar `GET .../deposits` para mostrar destino, memo y faltante.
- Confirmar con producto qué hacer con un depósito que llega a un campaign cerrado (hoy: `409`, aviso en el log y devolución manual).
- Confirmar con producto si se aceptan depósitos después de `end_day` (hoy sí, mientras siga en `awaiting_funding` o `active`).
- Campaign que nunca completa su presupuesto: se queda en `awaiting_funding` y la conciliación (que solo toma `active`/`closed`) no lo ve, así que lo depositado no tiene salida. Falta definir si se cancela y devuelve, o si arranca con lo que tenga.
