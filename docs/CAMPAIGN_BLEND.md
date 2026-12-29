# Supply y withdraw de Blend (tarjetas #4 y #5)

El presupuesto de un campaign rinde en el pool de Blend mientras dura y se retira al terminar.
Código: `src/lib/campaigns/blend.ts` (lógica), `src/lib/blend/pool.ts` (cliente del pool),
`src/lib/campaigns/blend-cron.ts` (job).

## Flujo

1. El campaign pasa a `active` cuando su fondeo cubre el presupuesto ([`CAMPAIGN_FONDEO.md`](./CAMPAIGN_FONDEO.md)).
2. **Supply (#4):** el job deposita el principal (Σ depósitos confirmados) en el pool desde la wallet
   de campaigns y guarda la posición en el campaign:
   - `blend_pool_id`: el pool (TestnetV2 en testnet);
   - `blend_position_id`: la wallet dueña de la posición (`CAMPAIGN_WALLET_ADDRESS`);
   - `blend_b_tokens` (columna nueva): los bTokens que le tocaron a **este** campaign. La wallet es
     compartida por todos los campaigns, así que la posición de cada uno se mide en bTokens.
3. **Withdraw (#5):** al día siguiente de `end_day` el job retira solo los bTokens del campaign
   (`bTokens × b_rate`, redondeado hacia abajo, para no tomar la parte de otro), escribe en el ledger
   lo que **realmente** llegó (sale del evento `withdraw` del pool, no de un cálculo) y el
   rendimiento realizado, y concilia (tarea 5 de Backend 2).

Solo se hace supply si el USDC del campaign es el del pool (`CAMPAIGN_ASSET` = USDC de Blend en testnet).

## Ledger

Misma convención que `reconcile-math` (+ entra a la wallet, − sale):

| kind | monto | llave de idempotencia |
| --- | --- | --- |
| `supply` | − lo suministrado | `supply:<hash>` |
| `withdraw` | + lo recibido | `withdraw:<hash>` |
| `realized_yield` | recibido − suministrado (con signo) | `realized_yield:<campaign>` |

Ejemplo real (testnet): supply −100, withdraw +100.0000057, rendimiento +0.0000057 → conciliación `ok`, faltante 0.

`status` de esas filas: `pending` (enviada, sin confirmar), `confirmed` o `failed` (la transacción no
entró a la red; no cuenta en nada y se puede reintentar).

## Garantías

- **La escritura en Stellar nunca va dentro de una transacción de BD.** Se arma y firma la
  transacción (su hash ya se conoce), se guarda la fila `pending` con ese hash bajo `FOR UPDATE` del
  campaign y después se envía.
- **Un solo supply y un solo withdraw por campaign**, aunque corran dos jobs a la vez: el segundo ve
  la fila del primero bajo el candado y no envía nada.
- **Si el proceso cae después de enviar**, la siguiente corrida busca el hash y termina el trabajo
  sin reenviar: éxito → `confirmed` con el monto del evento; fallo → `failed`; sin rastro tras
  5 minutos y Horizon tampoco la conoce → `failed`. Si Horizon sí la conoce pero el RPC no, queda
  `pending` y se avisa en el log para revisión manual.
- **Un withdraw pendiente bloquea la conciliación** (regla de Backend 2), y el cron de conciliación
  ya no toma campaigns con supply sin withdraw: los concilia este job justo después del withdraw. Si
  uno quedó `blocked` antes, el withdraw lo recupera.
- Las transacciones salen en serie (todas usan la secuencia de la misma cuenta).

## Configuración

- `CAMPAIGN_WALLET_SECRET`: llave S... de la wallet de campaigns. Debe corresponder a
  `CAMPAIGN_WALLET_ADDRESS`; si no, el job responde 503. **Solo en el env del servidor, nunca en el repo.**
- Pool y USDC: variables `BLEND_*` ([`BLEND_TESTNET_GO_NOGO.md`](./BLEND_TESTNET_GO_NOGO.md)).
- Job: `GET|POST /api/internal/campaigns/blend` con `Authorization: Bearer $CRON_SECRET`. Cada 5
  minutos, antes de `/api/internal/campaigns/reconcile`. Responde los conteos:
  `{ pending: {confirmed, failed, still_pending}, supplied, withdrawn, skipped, errors }`.
- Migración: `20261229120000_campaign_blend_b_tokens` agrega `Campaign.blend_b_tokens`. **Coordinar
  con David antes de correrla en staging/producción.**

## Pruebas

- Unitarias: `npx vitest run src/lib/campaigns/blend.test.ts` (cliente falso del pool).
- Real, contra MySQL local y la testnet: `npm run campaigns:blend-check`. Crea una wallet de
  campaigns y un negocio desechables, fondea dos campaigns y hace supply y withdraw reales.
  Se niega a correr si `DATABASE_URL` no es local.

```
OK   Supply × 2 a la vez: 1 supply, 1 fila(s): -100.0000000 confirmed
OK   Posición guardada: pool CCEBVDYM…, dueño GCDPL36R…, bTokens 91.9764879
OK   El USDC salió de la wallet: 150 → 50
OK   Supply repetido no hace nada
OK   Caída tras enviar → el job lo termina
OK   Withdraw antes del fin no hace nada
OK   Sin withdraw no entra a conciliación
OK   Withdraw × 2 a la vez: 1 fila(s): +100.0000057 confirmed
OK   Monto real = lo que llegó a la wallet
OK   Rendimiento realizado: 0.0000057
OK   Conciliado tras el withdraw: estado reconciled, conciliación ok, faltante 0.0000000, bTokens que quedan 0.0000026
OK   No tocó la parte de c2
OK   Job: withdraw + conciliación de c2: estado reconciled; recibido 50.0000028
OK   Job repetido no hace nada
OK   Pendiente perdida → failed
15/15 comprobaciones OK
```

## Límites conocidos y pendientes

- **Polvo:** como el retiro se redondea hacia abajo, quedan unos pocos stroops de bTokens por campaign
  (0.0000026 en la prueba, menos de 0.00001 USDC). Se quedan en la posición de la wallet; no afectan
  la conciliación. Se puede barrer más adelante.
- **Liquidez del pool:** si el pool no tiene USDC disponible al cierre, la simulación del withdraw
  falla, el job lo cuenta en `errors` y reintenta en la siguiente corrida (el campaign sigue sin conciliar).
- **Fees:** el job no escribe filas `fee` (las comisiones de red se pagan en XLM, no en el USDC del campaign).
- **Rendimiento negativo:** si el pool pierde, `realized_yield` es negativo y la conciliación lo
  refleja; el reparto lo define producto (pendiente de Backend 2).
- **Margen de recursos:** las transacciones de Blend llevan 25 % más de instrucciones, bytes y comisión de recursos que lo simulado. Sin eso, un withdraw justo tras un supply falló una vez en testnet con `ResourceLimitExceeded` (el RPC simuló sobre un ledger atrasado).
- Mainnet: falta decidir el pool y el USDC (Circle) de producción.
