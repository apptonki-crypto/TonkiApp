"use client";

import { usePollar } from "@pollar/react";
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { usePollarReady } from "src/components/PollarAppProvider";

import { IconCheck, IconClose, IconHex } from "src/components/profile/icons";
import { PayAssetPicker } from "src/components/wallet/PayAssetPicker";
import { readJsonSafely } from "src/lib/api/readJsonSafely";
import { describeSendPaymentFailure, logSendPaymentFailure, isRecoveryRequired } from "src/lib/charges/settlement/sendFailure";
import { OPEN_MEMBERSHIP_EVENT } from "src/lib/membership/events";
import {
  fetchMembershipClient,
  lockMembershipIntentClient,
  type MembershipInfo,
} from "src/lib/membership/fetchMembershipClient";
import {
  assetsWithEnough,
  insufficientFundsMessage,
  renewalCostLabel,
} from "src/lib/wallet/fundsMessage";

const noopSubscribe = () => () => {};
const SETTLE_ATTEMPTS = 24;
const SETTLE_DELAY_MS = 2500;
const HASH_KEY = "tonki:membership-tx";

/** Hash de una transferencia ya enviada que falta verificar (sobrevive a recargar). */
function readStoredHash(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(HASH_KEY);
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function daysLeft(expiresAt: string | null): number {
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86_400_000));
}

/**
 * Cuadro de membresía en la cabecera del admin, junto a la wallet. Al tocarlo abre el
 * pago de $350 MXN en el activo que elija (`PAYMENT_ASSETS`, p. ej. XLM o USDC).
 * La membresía la activa el servidor al verificar en Horizon.
 */
export function MembershipHud() {
  // usePollar solo existe dentro de PollarProvider, que se monta en el cliente.
  const ready = usePollarReady();
  if (!ready) return null;
  return <MembershipHudInner />;
}

function MembershipHudInner() {
  const { sendPayment, isAuthenticated, verified, openRecoveryModal } = usePollar();
  const [info, setInfo] = useState<MembershipInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<null | "preparing" | "sending" | "confirming">(null);
  const [error, setError] = useState<string | null>(null);
  const [quote, setQuote] = useState<string | null>(null);
  const [assetChoice, setAssetChoice] = useState<string | null>(null);
  // "Verificar pago" solo sirve si ya salió una transferencia; un error antes de enviar no la tiene.
  const [pendingHash, setPendingHash] = useState<string | null>(readStoredHash);
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  const load = useCallback(async () => {
    const result = await fetchMembershipClient();
    if (result.ok) setInfo(result.data);
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
      if (new URLSearchParams(window.location.search).get("membresia") === "1") {
        setOpen(true);
      }
    })();
  }, [load]);

  useEffect(() => {
    const onOpen = () => {
      setOpen(true);
      void load();
    };
    window.addEventListener(OPEN_MEMBERSHIP_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_MEMBERSHIP_EVENT, onOpen);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const settle = useCallback(
    async (hash: string): Promise<boolean> => {
      setBusy("confirming");
      for (let i = 0; i < SETTLE_ATTEMPTS; i += 1) {
        const res = await fetch("/api/admin/membership/settle", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tx_hash: hash }),
        });
        if (res.status === 202) {
          await sleep(SETTLE_DELAY_MS);
          continue;
        }
        const data = await readJsonSafely<{ success: boolean; error?: string }>(res);
        if (res.ok && data?.success) {
          try {
            window.sessionStorage.removeItem(HASH_KEY);
          } catch {}
          setPendingHash(null);
          await load();
          return true;
        }
        setError(data?.error ?? "No se pudo confirmar el pago.");
        return false;
      }
      setError("La red tarda en confirmar. Tu transferencia ya salió: toca Verificar pago en unos segundos.");
      return false;
    },
    [load]
  );

  const subscribe = async () => {
    setError(null);
    setBusy("preparing");
    try {
      const locked = await lockMembershipIntentClient(asset);
      if (!locked.ok) {
        setError(locked.error);
        return;
      }
      const intent = locked.data;
      // Sin saldo suficiente no se llama a Pollar: la transferencia fallaría en la red.
      if (intent.payer_funds?.enough === false) {
        setError(
          insufficientFundsMessage(
            intent.payer_funds,
            assetsWithEnough(info?.funds, intent.asset_code)
          )
        );
        void load();
        return;
      }
      setQuote(`${Number(intent.amount)} ${intent.asset_code}`);
      setBusy("sending");
      const outcome = await sendPayment({
        destination: intent.destination,
        amount: intent.amount,
        asset: intent.asset,
        options: { memo: { type: "text", value: intent.memo } },
      });
      if (outcome.status === "success" || outcome.status === "pending") {
        try {
          window.sessionStorage.setItem(HASH_KEY, outcome.hash);
        } catch {}
        setPendingHash(outcome.hash);
        await settle(outcome.hash);
      } else {
        logSendPaymentFailure("membresia", outcome);
        if (isRecoveryRequired(outcome)) openRecoveryModal();
        setError(describeSendPaymentFailure(outcome));
      }
    } catch {
      setError("No se pudo completar el pago.");
    } finally {
      setBusy(null);
    }
  };

  const retryVerify = async () => {
    if (!pendingHash) return;
    setError(null);
    await settle(pendingHash);
    setBusy(null);
  };

  const signedIn = isAuthenticated && verified;
  const active = info?.active ?? false;
  const left = daysLeft(info?.expires_at ?? null);
  const price = info?.price_mxn ?? 350;
  const working = busy !== null;
  const payAssets = info?.pay_assets?.length ? info.pay_assets : ["XLM"];
  const asset = assetChoice && payAssets.includes(assetChoice) ? assetChoice : payAssets[0];
  const selectedFunds = info?.funds?.find((f) => f.asset_code === asset);
  const fundsWarning =
    selectedFunds?.enough === false && !error
      ? insufficientFundsMessage(selectedFunds, assetsWithEnough(info?.funds, asset))
      : null;
  const renewalAlert = info?.renewal_funds_alert === true;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          void load();
        }}
        aria-haspopup="dialog"
        aria-label={
          active
            ? `Membresía activa, ${left} días${renewalAlert ? ". Tu wallet no alcanza para renovarla" : ""}`
            : "Suscribirte a la membresía"
        }
        className="group inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-tonki-chrome-border bg-tonki-chrome-elevated py-1 pl-1 pr-3 text-sm font-semibold text-tonki-chrome-text shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:border-tonki-accent/60 hover:bg-tonki-chrome-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tonki-accent/60 active:scale-95"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-tonki-accent text-tonki-accent-fg shadow-[0_0_12px_rgba(244,197,66,0.45)]">
          {active ? <IconCheck className="h-4 w-4" /> : <IconHex className="h-4 w-4" />}
        </span>
        <span className="tabular-nums">{active ? `${left} d` : "Membresía"}</span>
        {renewalAlert ? (
          <span
            aria-hidden="true"
            title="Tu wallet no alcanza para renovar la membresía"
            className="-mr-1 h-2.5 w-2.5 rounded-full bg-red-500 shadow-[0_0_8px_rgba(239,68,68,0.7)]"
          />
        ) : null}
      </button>

      {mounted
        ? createPortal(
            <AnimatePresence>
              {open ? (
                <motion.div
                  key="membership-modal"
                  className="fixed inset-0 z-[80]"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                >
                  <button
                    type="button"
                    aria-label="Cerrar membresía"
                    className="absolute inset-0 bg-tonki-chrome/70 backdrop-blur-sm"
                    onClick={() => !working && setOpen(false)}
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 sm:p-6">
                    <motion.section
                      role="dialog"
                      aria-modal="true"
                      aria-labelledby="membership-modal-title"
                      className="pointer-events-auto relative max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-[28px] bg-tonki-canvas text-tonki-text shadow-[0_30px_80px_-20px_rgba(0,0,0,0.6)]"
                      initial={{ y: 16, opacity: 0, scale: 0.96 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      exit={{ y: 12, opacity: 0, scale: 0.96 }}
                      transition={{ type: "spring", stiffness: 380, damping: 34 }}
                    >
                      <header className="relative overflow-hidden bg-tonki-chrome px-5 pb-6 pt-5 text-tonki-chrome-text">
                        <div className="tonki-hex-dark absolute inset-0 opacity-60" />
                        <div className="relative flex items-center justify-between gap-3">
                          <h2 id="membership-modal-title" className="text-base font-bold">
                            Membresía Tonki
                          </h2>
                          <button
                            type="button"
                            onClick={() => setOpen(false)}
                            aria-label="Cerrar"
                            className="rounded-full p-2 text-tonki-chrome-text-muted transition-colors hover:bg-tonki-chrome-hover hover:text-tonki-chrome-text"
                          >
                            <IconClose className="h-4 w-4" />
                          </button>
                        </div>
                        <p className="relative mt-3 text-4xl font-bold tabular-nums">
                          ${price} <span className="text-base font-semibold">MXN</span>
                        </p>
                        <p className="relative text-sm text-tonki-chrome-text-muted">
                          por {info?.days ?? 30} días · se paga en {payAssets.join(" o ")}
                        </p>
                      </header>
                      <div className="space-y-4 px-5 py-5">
                        <ul className="space-y-1.5 text-sm text-tonki-text-secondary">
                          <li>• CRM, cobros, QR del local y meseros</li>
                          <li>• Airdrops, premios y métricas</li>
                          <li>• Dinámicas en tus publicaciones</li>
                        </ul>
                        <p className="text-xs text-tonki-text-muted">
                          Sin membresía solo puedes hacer publicaciones normales.
                        </p>
                        {active ? (
                          <p className="rounded-xl bg-tonki-accent/15 px-3 py-2 text-sm font-semibold">
                            Activa hasta el{" "}
                            {new Date(info!.expires_at!).toLocaleDateString("es-MX", {
                              day: "numeric",
                              month: "long",
                              year: "numeric",
                            })}
                            . Renovar suma {info?.days ?? 30} días.
                          </p>
                        ) : null}
                        {renewalAlert ? (
                          <p
                            role="alert"
                            className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-tonki-text"
                          >
                            Tu membresía vence en {left} {left === 1 ? "día" : "días"} y tu wallet
                            no alcanza para renovarla
                            {renewalCostLabel(info?.funds) ? ` (necesitas ${renewalCostLabel(info?.funds)})` : ""}.
                            Carga saldo antes de que venza.
                          </p>
                        ) : null}
                        {signedIn ? (
                          <PayAssetPicker
                            assets={payAssets}
                            value={asset}
                            disabled={working}
                            funds={info?.funds}
                            onChange={(code) => {
                              setAssetChoice(code);
                              setError(null);
                            }}
                          />
                        ) : null}
                        {fundsWarning && !renewalAlert && !working ? (
                          <p
                            role="alert"
                            className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-tonki-text"
                          >
                            {fundsWarning}
                          </p>
                        ) : null}
                        {quote && working ? (
                          <p className="text-sm tabular-nums">Monto: {quote}</p>
                        ) : null}
                        {error ? (
                          <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-600">
                            {error}
                          </p>
                        ) : null}
                        {!signedIn ? (
                          <>
                            <p className="text-sm text-tonki-text-secondary">
                              Para pagar necesitas tu sesión de Pollar en este dispositivo.
                            </p>
                            <a
                              href={`/login?from=${encodeURIComponent("/admin/dashboard?membresia=1")}`}
                              className="block w-full rounded-xl bg-tonki-accent px-4 py-3 text-center font-bold text-tonki-accent-fg transition-colors hover:bg-tonki-accent-hover"
                            >
                              Iniciar sesión con Pollar
                            </a>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => void subscribe()}
                            className="w-full rounded-xl bg-tonki-accent px-4 py-3 font-bold text-tonki-accent-fg transition-colors hover:bg-tonki-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {busy === "preparing"
                              ? "Preparando…"
                              : busy === "sending"
                                ? "Confirma en tu wallet…"
                                : busy === "confirming"
                                  ? "Confirmando en la red…"
                                  : active
                                    ? "Renovar membresía"
                                    : "Suscribirme"}
                          </button>
                        )}
                        {error && !working && pendingHash ? (
                          <button
                            type="button"
                            onClick={() => void retryVerify()}
                            className="w-full text-center text-sm font-semibold underline"
                          >
                            Verificar pago
                          </button>
                        ) : null}
                      </div>
                    </motion.section>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body
          )
        : null}
    </>
  );
}
