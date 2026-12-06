"use client";

import { AnimatePresence, motion } from "framer-motion";
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import {
  IconChevronRight,
  IconClose,
  IconRefresh,
  IconWallet,
} from "src/components/profile/icons";
import {
  AddressRow,
  BalanceList,
  NetworkBadge,
  WalletEmptyNotice,
} from "src/components/wallet/WalletParts";
import { useWalletSummary } from "src/components/wallet/useWalletSummary";
import { formatMxn, formatMxnShort } from "src/lib/wallet/format";

const noopSubscribe = () => () => {};

/**
 * Contador de saldo siempre visible en la cabecera, al estilo de las monedas de un
 * videojuego. Al tocarlo abre el detalle de la wallet.
 */
export function WalletHud() {
  const { wallet, error, loading, refresh } = useWalletSummary();
  const [open, setOpen] = useState(false);
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );

  const openModal = () => {
    setOpen(true);
    void refresh();
  };

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const total = wallet?.funded ? formatMxnShort(wallet.total_mxn) : null;

  return (
    <>
      <button
        type="button"
        onClick={openModal}
        aria-haspopup="dialog"
        aria-label={
          total
            ? `Tu wallet: ${formatMxn(wallet?.total_mxn ?? null)}`
            : "Tu wallet"
        }
        className="group inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-tonki-chrome-border bg-tonki-chrome-elevated py-1 pl-1 pr-3 text-sm font-semibold text-tonki-chrome-text shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:border-tonki-accent/60 hover:bg-tonki-chrome-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tonki-accent/60 active:scale-95"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-tonki-accent text-tonki-accent-fg shadow-[0_0_12px_rgba(244,197,66,0.45)] transition-transform group-hover:rotate-[-8deg]">
          <IconWallet className="h-4 w-4" />
        </span>
        <span className="tabular-nums">
          {loading && !wallet ? (
            <span className="inline-block h-3 w-10 animate-pulse rounded bg-tonki-chrome-border align-middle" />
          ) : (
            (total ?? (error ? "—" : "$0"))
          )}
        </span>
      </button>

      {/* Portal al body: la cabecera usa backdrop-blur, que vuelve a la cabecera el
          marco de cualquier `fixed` dentro de ella y recortaba el modal. */}
      {mounted
        ? createPortal(
            <AnimatePresence>
              {open ? (
                <motion.div
                  key="wallet-modal"
                  className="fixed inset-0 z-[80]"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18 }}
                >
                  <button
                    type="button"
                    aria-label="Cerrar wallet"
                    className="absolute inset-0 bg-tonki-chrome/70 backdrop-blur-sm"
                    onClick={() => setOpen(false)}
                  />
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 sm:p-6">
                    <motion.section
                      role="dialog"
                      aria-modal="true"
                      aria-labelledby="wallet-modal-title"
                      className="pointer-events-auto relative max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-[28px] bg-tonki-canvas text-tonki-text shadow-[0_30px_80px_-20px_rgba(0,0,0,0.6)]"
                      initial={{ y: 16, opacity: 0, scale: 0.96 }}
                      animate={{ y: 0, opacity: 1, scale: 1 }}
                      exit={{ y: 12, opacity: 0, scale: 0.96 }}
                      transition={{
                        type: "spring",
                        stiffness: 380,
                        damping: 34,
                      }}
                    >
                      <header className="relative overflow-hidden bg-tonki-chrome px-5 pb-6 pt-5 text-tonki-chrome-text">
                        <div className="tonki-hex-dark absolute inset-0 opacity-60" />
                        <div className="relative flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <h2
                              id="wallet-modal-title"
                              className="text-base font-bold"
                            >
                              Tu wallet
                            </h2>
                            {wallet ? (
                              <NetworkBadge network={wallet.network} />
                            ) : null}
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void refresh()}
                              aria-label="Actualizar saldos"
                              className="rounded-full p-2 text-tonki-chrome-text-muted transition-colors hover:bg-tonki-chrome-hover hover:text-tonki-chrome-text"
                            >
                              <IconRefresh
                                className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
                              />
                            </button>
                            <button
                              type="button"
                              onClick={() => setOpen(false)}
                              aria-label="Cerrar"
                              className="rounded-full p-2 text-tonki-chrome-text-muted transition-colors hover:bg-tonki-chrome-hover hover:text-tonki-chrome-text"
                            >
                              <IconClose className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                        <p className="relative mt-4 text-xs font-semibold uppercase tracking-wider text-tonki-chrome-text-muted">
                          Saldo total aproximado
                        </p>
                        <p className="relative mt-1 text-4xl font-bold tabular-nums tracking-tight">
                          {wallet?.funded
                            ? formatMxn(wallet.total_mxn)
                            : formatMxn("0")}
                        </p>
                      </header>

                      <div className="flex flex-col gap-4 px-5 py-5">
                        {error ? (
                          <p className="rounded-2xl bg-tonki-danger/10 px-4 py-3 text-sm text-tonki-danger">
                            {error}
                          </p>
                        ) : null}

                        {wallet && wallet.funded ? (
                          <BalanceList balances={wallet.balances} />
                        ) : wallet ? (
                          <WalletEmptyNotice wallet={wallet} />
                        ) : loading ? (
                          <div className="space-y-3 py-2">
                            <div className="h-10 animate-pulse rounded-2xl bg-tonki-surface-hover" />
                            <div className="h-10 animate-pulse rounded-2xl bg-tonki-surface-hover" />
                          </div>
                        ) : null}

                        {wallet?.address ? (
                          <AddressRow
                            address={wallet.address}
                            explorerUrl={wallet.explorer_url}
                          />
                        ) : null}

                        <Link
                          href="/wallet"
                          onClick={() => setOpen(false)}
                          className="inline-flex items-center justify-center gap-1 rounded-2xl bg-tonki-cta px-4 py-3 text-sm font-semibold text-tonki-cta-fg transition-colors hover:bg-tonki-cta-hover"
                        >
                          Ver movimientos
                          <IconChevronRight className="h-4 w-4" />
                        </Link>
                      </div>
                    </motion.section>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}
    </>
  );
}
