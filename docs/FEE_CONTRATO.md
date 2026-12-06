# Contrato de comisión (`tonki-fee`)

6 de diciembre de 2026. Entregable D2 del SOW de Instawards: contrato de comisión en Stellar testnet.

Código: `contracts/contracts/tonki-fee/` (`src/lib.rs`, `src/test.rs`). Es independiente de `tonki-dynamic`.

## Qué hace

`pay(payer, merchant, amount)`: el pagador firma una vez. El contrato manda `amount - fee` al negocio y `fee` a la tesorería de Tonki, en el token configurado (XLM o USDC, como contrato de activo de Stellar).

- Comisión: `floor(amount * fee_bps / 10_000)`. Redondea hacia abajo.
- Tope: `MAX_FEE_BPS = 1000` (10 %). El constructor y `set_fee_bps` lo rechazan por encima.
- Solo `admin` cambia la tasa (`set_fee_bps`) o la tesorería (`set_treasury`).
- `fee_for(amount)` calcula sin mover fondos.
- Monto ≤ 0 o pagador = negocio: error. Fondos insuficientes: falla y no mueve nada.
- Evento `FeeCollected` con pagador, negocio, monto y comisión.

Los montos van en la unidad mínima del token (stroops para XLM, 7 decimales).

## Pruebas

```bash
cd contracts && cargo test -p tonki-fee   # 10 pruebas
stellar contract build --package tonki-fee
```

Cubren: cálculo en bps y redondeo, reparto negocio/tesorería, tasa 0, montos inválidos, fondos insuficientes, tope, cambio de tasa y tesorería por el admin, **un tercero no puede cambiar la tasa** y **nadie paga por otro sin su firma**.

## Evidencia en testnet

| Dato | Valor |
|---|---|
| Contract ID | `CBR4EKMFRK4Z4MNVM2P3TDXFS6C2QKY3YQ4CBRDNURCRTZA3X62YNOLY` |
| Despliegue (tx) | `a13fc8652225ea102cb05de1611188ae6bd617a99c96630876c4bfd67fb2a93b` |
| Pago con comisión (tx) | `d09e31159459fd9bcdfbcf223567979c38b9ca3d4523e16dfd8ed05f4c22e811` |
| Token | XLM nativo (`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`) |
| Tasa | 250 bps (2.5 %) |

Pago demo de 100 XLM: el negocio recibió 97.5 XLM y la tesorería 2.5 XLM. El evento `FeeCollected` quedó en la transacción.

Enlaces: `https://stellar.expert/explorer/testnet/contract/CBR4EKMFRK4Z4MNVM2P3TDXFS6C2QKY3YQ4CBRDNURCRTZA3X62YNOLY` y `https://stellar.expert/explorer/testnet/tx/d09e31159459fd9bcdfbcf223567979c38b9ca3d4523e16dfd8ed05f4c22e811`.

Las cuentas de la demo (pagador, negocio, tesorería, deployer) son de prueba en testnet y viven en la CLI de Stellar (`stellar keys ls`), no en el repo.

## Lo que no hace todavía

- La app no lo llama. Cobrar por este contrato en el flujo real de `/cobro` implicaría cambiar la verificación en Horizon, que hoy espera un pago directo con memo.
- Solo XLM probado. Para USDC hay que desplegar otra instancia con el contrato de activo de USDC de testnet.
- La tesorería de la demo es una cuenta de prueba, no una definitiva.
