# Go/no-go de Blend en testnet

Tarjeta #1 del sprint Instaward (10 dic – 8 ene). Verificado on-chain el **2026-12-21**.

## Decisión: GO

Hay un pool de Blend vivo en testnet que acepta USDC, tiene liquidez y permite supply y withdraw de punta a punta. **No hace falta pedir enmienda de alcance.** D2 (fondeo, supply, withdraw y pagos) puede seguir con integración real, sin simulador.

## Criterios de aceptación

| Criterio | Resultado |
|---|---|
| Pool de prueba de Blend confirmado | `TestnetV2` `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`, estado 0 (admin activo: admite supply y withdraw) |
| Asset USDC de testnet confirmado | SAC `CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU` = `USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56`, 7 decimales |
| Liquidez confirmada | Reserva USDC: ~213,200 suministrados, ~44,000 disponibles, uso 79 % |
| Decisión documentada | Este archivo |
| Si no hay pool compatible, pedir enmienda | No aplica |

## Prueba de punta a punta

Con una cuenta desechable de testnet (`npm run blend:check -- --e2e`):

1. Friendbot fondea la cuenta con XLM.
2. El faucet de Blend crea las trustlines y envía 1,000 USDC.
3. `pool.submit` con `request_type = 0` (Supply) deposita 100 USDC. La posición queda en bTokens.
4. `pool.submit` con `request_type = 1` (Withdraw) retira todo. El saldo vuelve a 1,000.0000018 USDC: el pool paga rendimiento real, aunque en segundos sea mínimo.

Corrida de referencia: [cuenta en stellar.expert](https://stellar.expert/explorer/testnet/account/GCXLGAPU7VZUB3W7WYRXWLXCYEXCBU3PIUHPVTED2EG4IJCPMCJNXQM3), supply `ddaa8c6a…c460`, withdraw `a8ab8bdf…7300`.

## Lo que esto implica para el resto de D2

- **El USDC de testnet es el de Blend, no el de Circle.** El faucet de Circle da `USDC:GBBD47…` y el pool no lo acepta. En staging, `CAMPAIGN_ASSET` debe ser `USDC:GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56` para que el fondeo detectado (tarjeta #3) sea el mismo dinero que entra al pool (#4).
- **Cómo consigue USDC de prueba un comercio:** con el faucet de Blend (`GET {BLEND_FAUCET_URL}/getAssets?userId=G…`). Devuelve un sobre XDR que la cuenta firma y envía; desde el navegador solo funciona en testnet.blend.capital (CORS), así que en Tonki habría que pasarlo por el servidor. El DEX no sirve: 100 XLM dan ~0.26 USDC.
- **Las operaciones del pool** son `submit(from, spender, to, requests)` con `Request { address, amount, request_type }`. Supply sin colateral = 0, Withdraw = 1. Leer la posición: `get_positions(user)` (campo `supply`, en bTokens; multiplicar por `b_rate / 1e12`).

## Riesgos

- **Reinicios de testnet.** La lista oficial de contratos (`blend-utils/testnet.contracts.json`) no cambia desde el 18-dic-2025. Si SDF reinicia la testnet, Blend vuelve a desplegar con otros IDs. Por eso todo vive en `src/lib/blend/config.ts` y se puede cambiar por env (`BLEND_POOL_ID`, `BLEND_USDC_CONTRACT_ID`, `BLEND_USDC_ISSUER`, `BLEND_BACKSTOP_ID`, `BLEND_RPC_URL`, `BLEND_HORIZON_URL`, `BLEND_FAUCET_URL`). Antes de una demo: `npm run blend:check`.
- **Uso alto del pool.** Con 79 % de uso hay ~44,000 USDC libres. Si llegara a 100 %, un withdraw podría quedar limitado; el ledger (#11) ya bloquea el pago si el retiro queda pendiente.
- **El faucet es de terceros** (un endpoint de Blend en AWS). No hay límites publicados. Para la demo conviene fondear las cuentas con tiempo.
- **Rendimiento pequeño.** En una campaign de pocos días el rendimiento neto puede salir en fracciones de centavo. El pago al comercio (#6) solo aplica si es positivo, y la demo debe explicarlo.

## Fuentes

- Contratos oficiales de testnet: [blend-capital/blend-utils · testnet.contracts.json](https://github.com/blend-capital/blend-utils/blob/main/testnet.contracts.json)
- Despliegues: [docs.blend.capital/mainnet-deployments](https://docs.blend.capital/mainnet-deployments)
- Faucet: función `faucet()` en [blend-capital/blend-ui · src/contexts/wallet.tsx](https://github.com/blend-capital/blend-ui/blob/main/src/contexts/wallet.tsx)
