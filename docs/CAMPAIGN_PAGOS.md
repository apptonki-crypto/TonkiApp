# Pagos on-chain del campaign (tarjeta #6)

Cuando el comercio aprueba el snapshot de elegibles, Tonki paga en el USDC del campaign, desde
la wallet de campaigns:
- a cada cliente del snapshot, su recompensa (`CampaignSnapshotEntry.amount`);
- al comercio, el rendimiento neto positivo (`CampaignSnapshot.merchant_amount`).

Código: `src/lib/campaigns/payouts.ts` (lógica), `src/lib/campaigns/payouts-cron.ts` (job).
El reparto lo calcula Backend 2 (`snapshot-math.ts`); aquí solo se ejecuta.

## Flujo

```
withdraw + conciliación (#5) → snapshot (tarea 6) → aprobación del comercio → approved
  → job de pagos: crea un CampaignPayout por destinatario → envía cada uno → confirmed → campaign paid
```

1. **Preparar** (`prepareCampaignPayouts`): con `assertDistributionAuthorized` en verde (campaign y
   snapshot aprobados por el comercio dueño, hash intacto y conciliación sin faltante), crea una
   fila por cliente con monto > 0 y una para el comercio si hay rendimiento. Nunca reparte más de lo
   que realmente se retiró de Blend (`actual_amount`). Sin nada que pagar, el campaign pasa a `paid`.
2. **Enviar** (`sendPayout`): revisa que la wallet destino exista y tenga línea de confianza, firma
   un pago (vence en 60 s, memo `Tonki recompensa` / `Tonki rendimiento`), lo marca `sent` con su
   hash y lo envía. Antes de cada envío se vuelve a comprobar la autorización y que el pago coincida
   con el snapshot (monto y wallet).
3. **Confirmar**: la fila pasa a `confirmed` y se escribe `payout_customer`/`payout_merchant` (−monto)
   en el ledger. Cuando ya no queda ninguno, el campaign pasa a `paid`.

## Un reintento nunca paga dos veces

| Situación | Qué pasa |
| --- | --- |
| Dos jobs a la vez | Cada pago se toma con un UPDATE condicional (`pending` y sin hash → `sent` con hash): solo uno lo envía. |
| Se repite la preparación | Llave única por destinatario (`payout:customer:<entry>`, `payout:merchant:<campaign>`) y revisión bajo `FOR UPDATE`. |
| Se pierde la respuesta de la red | La fila queda `sent`; la siguiente corrida busca el hash en Horizon y la confirma sin reenviar. |
| La transacción falló en un ledger | Horizon lo dice: la fila vuelve a `pending` y se paga con otra transacción. |
| Firmada pero nunca llegó | Se espera a que venza (60 s + margen, 3 min en total) y a que el último ledger ingerido por Horizon también haya pasado ese momento. Se busca el hash otra vez y, si sigue sin aparecer, se reintenta. |
| Horizon atrasado o sin responder | La fila sigue `sent`: la transacción pudo entrar y todavía no verse. No se libera hasta que Horizon se ponga al día. |
| Wallet sin línea de confianza o inexistente | No se firma nada; queda `pending` con el motivo en `last_error`, sube `attempts` y pasa atrás en la fila: se reintenta sin frenar a los demás. |

## Configuración

- Firma la misma wallet que el fondeo y Blend: `CAMPAIGN_WALLET_ADDRESS` + `CAMPAIGN_WALLET_SECRET`
  (solo en el env del servidor). Sin ella el job responde 503.
- Job: `GET|POST /api/internal/campaigns/payouts` con `Authorization: Bearer $CRON_SECRET`, cada
  5 minutos. Hasta 25 pagos por corrida, primero los de menos `attempts`; todo pago que no sale
  (destino, autorización, snapshot o error) sube `attempts` para no ocupar siempre el lote. Responde
  `{ prepared, confirmed, sent, released, waiting, blocked, errors }`.
- Recibos para el comercio: `GET /api/admin/campaigns/[campaignId]/payouts` (solo el dueño), con
  estado, hash y enlace a stellar.expert de cada pago confirmado.

## Evidencia en testnet (2026-12-29)

`npm run campaigns:payouts-check` corre la cadena completa contra MySQL local y la testnet:
fondeo de 100 USDC → supply a Blend → withdraw y conciliación → snapshot → aprobación → pagos.
Tres clientes (el 3.º sin línea de confianza al principio) y el comercio.

```
retirado de Blend 100.0000521; reparto: cliente 1 50.0000000, cliente 2 25.0000000, cliente 3 25.0000000, comercio 0.0000521

OK   Dos jobs a la vez, respuesta perdida: pagos 4; sent 3
OK   Cliente sin trustline: no se envía: pending: La wallet no tiene línea de confianza para USDC
OK   Job confirma lo enviado sin reenviar: confirmed 2, waiting 1 (el otro chocó de secuencia y esperó a vencer)
OK   Firmado y nunca enviado: espera, no reintenta
OK   Vencido → se reintenta y se paga: released 2, confirmed 2
OK   Recibió exactamente lo suyo (cliente 1): debía 50.0000000, recibió 50.0000000
OK   Recibió exactamente lo suyo (cliente 2): debía 25.0000000, recibió 25.0000000
OK   Recibió exactamente lo suyo (cliente 3): debía 25.0000000, recibió 25.0000000
OK   Recibió exactamente lo suyo (comercio): debía 0.0000521, recibió 0.0000521
OK   Rendimiento neto positivo al comercio: rendimiento 0.0000521 USDC
OK   Ledger = lo que salió de la wallet, campaign paid: 4 filas, 100.0000521 en ledger, 100.0000521 salieron, estado paid
OK   Job repetido no paga nada
12/12 comprobaciones OK
```

Recibos (testnet):

| Destinatario | Monto (USDC) | Transacción |
| --- | --- | --- |
| Cliente 1 | 50.0000000 | [10e274a0…](https://stellar.expert/explorer/testnet/tx/10e274a0ce53b5d82f0335a98234a4868e6f982a506251999c78a09ea2ce075d) |
| Cliente 2 | 25.0000000 | [537d9912…](https://stellar.expert/explorer/testnet/tx/537d99124b78e74fc25ff2739637f3e4772d1df2037b6af1c6904678b2892d9a) |
| Cliente 3 | 25.0000000 | [bac922fc…](https://stellar.expert/explorer/testnet/tx/bac922fcd3205590e56970d6d0a7f56c9a2025d89ccd3b7d85a16cdc4a282828) |
| Comercio (rendimiento) | 0.0000521 | [3d0d3b47…](https://stellar.expert/explorer/testnet/tx/3d0d3b47b9cd11741bf51620ec271cb5b96880470257e53e445b2acca5cb0a5e) |

Wallet de campaigns de la prueba: [GA6EUBZO…](https://stellar.expert/explorer/testnet/account/GA6EUBZOS4M47QXTNNNXT6ZAAB7WMPJZCMTAUZILHTYJTLWR5SMOL5VL).
Las cuentas son desechables (friendbot); la testnet se reinicia periódicamente, así que los
enlaces pueden dejar de existir: la prueba se puede volver a correr cuando se quiera.

Unitarias: `npx vitest run src/lib/campaigns/payouts.test.ts`.

## Pendientes y decisiones de producto

- **Clientes sin línea de confianza a USDC:** hoy su pago espera a que la agreguen. Alternativa:
  pagarles con un *claimable balance* (no requiere trustline para crearse; el cliente lo reclama
  después). Decidir con producto y con lo que soporte la wallet de Pollar.
- **Reparto del rendimiento:** sigue siendo la propuesta de Backend 2 (negativo a clientes,
  positivo al comercio), pendiente de confirmar con el PM.
- **Saldo de la wallet:** si no alcanza (no debería: nunca se reparte más de lo retirado), el pago
  falla en la red, vuelve a `pending` y se reintenta; `attempts` y `last_error` lo dejan ver.
- Hallazgo de esta tarjeta: el withdraw de Blend justo después del supply falló una vez con
  `ResourceLimitExceeded` (el RPC simuló sobre un ledger atrasado). El sistema lo manejó (fila
  `failed`, reintento), y además ahora las transacciones de Blend llevan 25 % de margen de recursos.
