# Wallets y permisos (evidencia D2)

6 de diciembre de 2026. Cómo se cumple lo que pide el SOW de Instawards para wallets y permisos, y qué prueba lo respalda. El contrato de comisión está en [`FEE_CONTRATO.md`](./FEE_CONTRATO.md).

## Wallet de negocio y de usuario

`GET /api/wallet` y `GET /api/wallet/movements` sirven a cualquier cuenta activa (cliente, negocio o mesero) con el mismo código. Leen la wallet guardada en el `User` de la **sesión**. No aceptan una dirección por parámetro, así que nadie puede consultar la wallet de otro por esa vía.

- Saldos: todos los activos de la cuenta en Horizon (XLM primero), valuados en pesos.
- Historial: pagos, pagos por ruta y fondeos, con paginación por cursor y enlace al explorador.
- Sin wallet válida: saldos vacíos y historial vacío, no un error.

## Permisos para aprobar operaciones

| Operación | Quién puede | Dónde se verifica |
|---|---|---|
| Crear cobros, escribir como negocio | Cuenta `admin` activa | `requireActiveAdminSession` (lee la BD, no el JWT) |
| Cobrar como mesero | Mesero activo de un negocio activo | `requireActiveStaffSession` |
| Participar como cliente | Cuenta `user` activa | `requireActiveClientSession` |
| Pagar un cobro | Solo un cliente activo; no el dueño del cobro; solo el primero que lo abre | `lockPaymentIntent` |
| Acreditar Tonkis | Solo el cliente que bloqueó el pago, y solo tras confirmar en Horizon | `settleChargePayment` |

La firma de los pagos la hace el cliente con Pollar en su navegador. El servidor nunca firma pagos de clientes.

## Sin llaves privadas en UI ni API

- La base de datos no tiene columnas de llaves. `User` guarda solo `wallet_address` (dirección pública).
- La app no genera ni almacena llaves de wallets: las custodia Pollar.
- El único secreto Stellar del servidor es `STELLAR_DEPLOYER_SECRET_KEY` (despliegue de contratos de dinámicas). Está en variables de entorno del servidor, sin `NEXT_PUBLIC_`, y ninguna ruta lo devuelve.
- `includeAuthorSecrets` en las dinámicas son códigos promocionales visibles solo para el autor, no llaves de wallet.
- Prueba: la respuesta de `/api/wallet` se revisa contra patrones de llave secreta Stellar (`S…` de 56 caracteres) y palabras como `secret`, `seed`, `mnemonic`.

## Pruebas

```bash
npx vitest run src/lib/api src/lib/wallet/session.test.ts app/api/wallet src/lib/charges/settlement/intent.test.ts
```

| Archivo | Qué prueba |
|---|---|
| `src/lib/api/requireActiveRoles.test.ts` | Admin y cliente: sin sesión 401; rol equivocado o cuenta suspendida 403, aunque el JWT diga otra cosa |
| `src/lib/api/requireActiveStaff.test.ts` | Mesero revocado o de un negocio suspendido pierde acceso |
| `src/lib/wallet/session.test.ts` | Negocio, cliente y mesero ven su wallet; solo la de la sesión; dirección inválida = sin wallet |
| `app/api/wallet/route.test.ts` | 401 sin sesión; ignora `?address=`; devuelve XLM y USDC; sin secretos en la respuesta; cursor inválido 400 |
| `src/lib/charges/settlement/intent.test.ts` | Negocio/mesero no pagan; el dueño no se paga a sí mismo; un segundo cliente recibe 409; carrera entre dos clientes; cobro vencido, pagado o inexistente |

## Pendiente

- USDC en testnet: el código lo muestra si la cuenta lo tiene, pero falta probarlo con una cuenta real con trustline y saldo.
- Verificar a mano `/wallet` con una sesión real de negocio y otra de cliente (las pruebas cubren la lógica, no la pantalla).
