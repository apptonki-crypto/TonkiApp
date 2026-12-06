# Reporte de QA: ruta de pago y wallets

6 de diciembre de 2026. Alcance: cobro con pago Stellar, wallet, permisos y contrato de comisión, en testnet. Quedan fuera de este reporte el on/off-ramp con Etherfuse y la app móvil instalable (no existen todavía).

## Resumen

| Verificación | Resultado |
|---|---|
| `npm test` (vitest) | 362 pruebas, 48 archivos, todas pasan |
| `cargo test` (contratos) | 29 pruebas (19 `tonki-dynamic`, 10 `tonki-fee`), todas pasan |
| `npx tsc --noEmit` | Sin errores |
| `npx eslint .` | 7 errores y 27 avisos, todos anteriores a este trabajo y fuera de la ruta de pago (efectos con `setState` en login, imágenes y perfil; un `<a>` en la presentación) |
| Prueba de punta a punta con sesión real de Pollar | **No realizada** |
| Pantalla `/wallet` con sesión real | **No realizada** |

Las pruebas automáticas usan mocks de base de datos y de Horizon. Demuestran la lógica, no la integración con Pollar ni con la red.

## Escenarios del SOW

### Éxito

| Escenario | Prueba |
|---|---|
| Pago verificado en Horizon, cobro marcado pagado y Tonkis acreditados una sola vez | `settle.test.ts` «verifies on-chain…» |
| Transferencia correcta: memo, activo, destino y monto | `horizon.test.ts` «accepts a successful transfer…» |
| Acreditación redondeada, una sola recompensa | `creditCharge.test.ts` |
| Pago con comisión en testnet: 100 XLM, 97.5 al negocio y 2.5 a la tesorería | Tx `d09e31159459fd9bcdfbcf223567979c38b9ca3d4523e16dfd8ed05f4c22e811` |

### Fondos insuficientes

| Escenario | Prueba |
|---|---|
| La wallet del cliente no alcanza: mensaje en español, sin texto crudo de la red | `sendFailure.test.ts` |
| Contrato de comisión con pagador sin saldo (100 000 XLM): rechazado en simulación, no se envía nada | Testnet: `Error(Contract, #10)`; prueba `fondos_insuficientes_no_mueve_nada` |
| Transferencia menor al monto del cobro: 402, sin acreditar | `settle.test.ts`, `settle.failures.test.ts`, `horizon.test.ts` |
| Wallet sin la línea de confianza del activo | `sendFailure.test.ts` |

### Transacción fallida

| Escenario | Prueba |
|---|---|
| Transacción fallida en la red: 402, sin marcar pagado ni acreditar | `settle.failures.test.ts`, `horizon.test.ts` |
| Memo de otro cobro, destino, activo o remitente equivocados | `horizon.test.ts`, `settle.failures.test.ts` |
| Hash mal formado: 400 sin llamar a la red | `settle.test.ts` |
| Hash ya usado en otro cobro: bloqueado | `settle.test.ts` |
| Horizon caído o el hash aún no aparece: 202 y reintento, sin acreditar | `settle.test.ts`, `settle.failures.test.ts` |
| Fallidas excluidas del historial de la wallet | `wallet/horizon.test.ts` |

### Duplicados y carreras

| Escenario | Prueba |
|---|---|
| Reintento de un pago ya confirmado: solo reintenta la acreditación, no verifica de nuevo | `settle.test.ts` |
| Cobro ya acreditado: 409, sin verificar ni acreditar | `settle.failures.test.ts` |
| Dos clientes pagan el mismo cobro: gana el primero, el otro recibe 409 | `intent.test.ts` |

### Permisos

Detalle en [`WALLETS_PERMISOS.md`](./WALLETS_PERMISOS.md). Resumen: negocio, mesero y cliente solo ven su propia wallet; un rol equivocado o una cuenta suspendida recibe 403 aunque el JWT diga otra cosa. En testnet, `set_fee_bps` desde una cuenta que no es admin fue rechazado (`Missing signing key`) y la tasa siguió en 250 bps.

## Hallazgos

| # | Hallazgo | Gravedad | Estado |
|---|---|---|---|
| 1 | Un pago rechazado por saldo insuficiente mostraba al cliente el texto crudo que devuelve Pollar (`outcome.details`), en inglés o con códigos de red | Media | **Corregido**: `describeSendPaymentFailure`, con pruebas |
| 2 | El contrato de comisión no se usa en el flujo de `/cobro` | Informativo | Abierto. Integrarlo exige cambiar la verificación en Horizon |
| 3 | Las pruebas de saldo insuficiente de la app dependen de que el texto de error de Pollar contenga palabras como `underfunded` o `insufficient`. No se confirmó contra una respuesta real de Pollar | Media | Abierto. Si el texto no coincide, el cliente ve el mensaje genérico (no se rompe nada) |
| 4 | Nadie ha pagado un cobro real con sesión de Pollar | Alta para aceptación | Abierto (ya estaba en `FALTANTES.md`) |
| 5 | Migraciones sin aplicar en Hostinger | Alta para producción | Abierto (ya estaba en `FALTANTES.md`) |

No se encontraron bugs críticos abiertos en la lógica de la ruta de pago cubierta por pruebas. Eso **no equivale** a «cero bugs críticos» en el sentido del SOW, mientras los hallazgos 4 y 5 sigan abiertos.

## Cómo repetir

```bash
npm test && npx tsc --noEmit
cd contracts && cargo test
```

Pruebas de testnet del contrato de comisión: ver comandos y direcciones en [`FEE_CONTRATO.md`](./FEE_CONTRATO.md). Fondos insuficientes: `pay` con un monto mayor al saldo. No autorizado: `set_fee_bps` firmado por una cuenta que no sea el admin.

## Lo que falta para cerrar el QA del SOW

- Prueba de punta a punta con sesión real de Pollar (hallazgo 4), con captura o video.
- Pantalla `/wallet` con una sesión de negocio y otra de cliente.
- USDC en testnet con trustline y saldo.
- Build instalable, pantallas de depósito/retiro y video de demostración: dependen de la app móvil y del on/off-ramp.
