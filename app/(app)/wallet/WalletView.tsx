"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  IconArrowIn,
  IconArrowOut,
  IconExternal,
  IconRefresh,
} from "src/components/profile/icons";
import {
  AddressRow,
  BalanceList,
  NetworkBadge,
  WalletEmptyNotice,
} from "src/components/wallet/WalletParts";
import { useWalletSummary } from "src/components/wallet/useWalletSummary";
import { fetchWalletMovementsClient } from "src/lib/wallet/fetchWalletClient";
import {
  formatAssetAmount,
  formatMovementDate,
  formatMxn,
  movementLabel,
  shortAddress,
} from "src/lib/wallet/format";
import type { WalletMovement } from "src/lib/wallet/types";

function MovementRow({
  movement,
  explorerUrl,
}: {
  movement: WalletMovement;
  explorerUrl: string;
}) {
  const incoming = movement.direction === "in";
  return (
    <li>
      <a
        href={`${explorerUrl}/tx/${movement.tx_hash}`}
        target="_blank"
        rel="noopener noreferrer"
        className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-tonki-surface-hover"
      >
        <span
          aria-hidden="true"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
            incoming
              ? "bg-emerald-600/10 text-emerald-700"
              : "bg-tonki-cta/10 text-tonki-cta"
          }`}
        >
          {incoming ? <IconArrowIn className="h-5 w-5" /> : <IconArrowOut className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-tonki-text">{movementLabel(movement)}</p>
          <p className="truncate text-xs text-tonki-text-muted">
            {movement.counterparty
              ? `${incoming ? "De" : "A"} ${shortAddress(movement.counterparty)} · `
              : ""}
            {formatMovementDate(movement.created_at)}
          </p>
        </div>
        <div className="flex items-center gap-2 text-right">
          <p
            className={`font-semibold tabular-nums ${
              incoming ? "text-emerald-700" : "text-tonki-text"
            }`}
          >
            {incoming ? "+" : "−"}
            {formatAssetAmount(movement.amount)}{" "}
            <span className="text-xs font-medium text-tonki-text-muted">{movement.asset_code}</span>
          </p>
          <IconExternal className="h-3.5 w-3.5 shrink-0 text-tonki-text-faint opacity-0 transition-opacity group-hover:opacity-100" />
        </div>
      </a>
    </li>
  );
}

export function WalletView() {
  const { wallet, error, loading, refresh } = useWalletSummary();
  const [movements, setMovements] = useState<WalletMovement[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [explorerUrl, setExplorerUrl] = useState("");
  const [movementsError, setMovementsError] = useState<string | null>(null);
  const [movementsLoading, setMovementsLoading] = useState(true);
  const request = useRef(0);

  const fetchMovements = useCallback(async (after: string | null) => {
    const id = ++request.current;
    const result = await fetchWalletMovementsClient(after);
    if (id !== request.current) return;
    setMovementsLoading(false);
    if (!result.ok) {
      setMovementsError(result.error);
      return;
    }
    setMovementsError(null);
    setExplorerUrl(result.data.explorer_url);
    setCursor(result.data.next_cursor);
    setMovements((prev) =>
      after ? [...prev, ...result.data.movements] : result.data.movements
    );
  }, []);

  const loadMovements = useCallback(
    (after: string | null) => {
      setMovementsLoading(true);
      return fetchMovements(after);
    },
    [fetchMovements]
  );

  useEffect(() => {
    const id = ++request.current;
    void (async () => {
      const result = await fetchWalletMovementsClient(null);
      if (id !== request.current) return;
      setMovementsLoading(false);
      if (!result.ok) {
        setMovementsError(result.error);
        return;
      }
      setExplorerUrl(result.data.explorer_url);
      setCursor(result.data.next_cursor);
      setMovements(result.data.movements);
    })();
    return () => {
      request.current += 1;
    };
  }, []);

  const reloadAll = () => {
    void refresh();
    void loadMovements(null);
  };

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pb-8 pt-6 sm:px-6">
      <section className="relative overflow-hidden rounded-[28px] bg-tonki-chrome px-5 py-6 text-tonki-chrome-text shadow-[0_20px_50px_-24px_rgba(0,0,0,0.6)] sm:px-7">
        <div className="tonki-hex-dark absolute inset-0 opacity-60" />
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold">Mi wallet</h1>
            {wallet ? <NetworkBadge network={wallet.network} /> : null}
          </div>
          <button
            type="button"
            onClick={reloadAll}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-tonki-chrome-text-muted transition-colors hover:bg-tonki-chrome-hover hover:text-tonki-chrome-text"
          >
            <IconRefresh className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Actualizar
          </button>
        </div>
        <p className="relative mt-5 text-xs font-semibold uppercase tracking-wider text-tonki-chrome-text-muted">
          Saldo total aproximado
        </p>
        {loading && !wallet ? (
          <div className="relative mt-2 h-10 w-48 animate-pulse rounded-xl bg-tonki-chrome-border" />
        ) : (
          <p className="relative mt-1 text-4xl font-bold tabular-nums tracking-tight sm:text-5xl">
            {formatMxn(wallet?.funded ? wallet.total_mxn : "0")}
          </p>
        )}
        <p className="relative mt-2 text-xs text-tonki-chrome-text-muted">
          Valor en pesos con el tipo de cambio actual. Tus Tonkis no cuentan aquí: viven en tu
          cuenta, no en la wallet.
        </p>
      </section>

      {error ? (
        <p className="rounded-2xl bg-tonki-danger/10 px-4 py-3 text-sm text-tonki-danger">{error}</p>
      ) : null}

      <section className="rounded-3xl border border-tonki-border bg-white px-5 py-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-tonki-text-muted">Saldos</h2>
        {wallet && wallet.funded ? (
          <BalanceList balances={wallet.balances} />
        ) : wallet ? (
          <div className="pt-3">
            <WalletEmptyNotice wallet={wallet} />
          </div>
        ) : (
          <div className="space-y-3 py-3">
            <div className="h-10 animate-pulse rounded-2xl bg-tonki-surface-hover" />
            <div className="h-10 animate-pulse rounded-2xl bg-tonki-surface-hover" />
          </div>
        )}
        {wallet?.address ? (
          <div className="mt-3">
            <AddressRow address={wallet.address} explorerUrl={wallet.explorer_url} />
          </div>
        ) : null}
      </section>

      <section className="rounded-3xl border border-tonki-border bg-white px-5 py-4">
        <h2 className="text-sm font-bold uppercase tracking-wider text-tonki-text-muted">Depositar</h2>
        {wallet?.address ? (
          <>
            <p className="mt-2 text-sm text-tonki-text-secondary">
              Envía XLM o USDC a esta dirección de Stellar desde otra wallet o exchange. El saldo
              aparece aquí al confirmarse.
            </p>
            <p className="mt-3 break-all rounded-2xl border border-tonki-border bg-tonki-surface px-3 py-2 font-mono text-xs text-tonki-text-secondary">
              {wallet.address}
            </p>
            <div className="mt-2">
              <AddressRow address={wallet.address} explorerUrl={wallet.explorer_url} />
            </div>
          </>
        ) : null}
        <button
          type="button"
          disabled
          className="mt-3 w-full cursor-not-allowed rounded-2xl border border-tonki-border px-4 py-2.5 text-sm font-semibold text-tonki-text-faint"
        >
          Cargar pesos (próximamente)
        </button>
      </section>

      <section className="overflow-hidden rounded-3xl border border-tonki-border bg-white">
        <h2 className="px-5 pb-2 pt-4 text-sm font-bold uppercase tracking-wider text-tonki-text-muted">
          Movimientos
        </h2>

        {movements.length > 0 ? (
          <ul className="divide-y divide-tonki-border">
            {movements.map((m) => (
              <MovementRow key={m.id} movement={m} explorerUrl={explorerUrl} />
            ))}
          </ul>
        ) : !movementsLoading && !movementsError ? (
          <p className="px-5 pb-5 text-sm text-tonki-text-muted">
            Todavía no hay movimientos. Aquí aparecerán los pagos que envíes y recibas.
          </p>
        ) : null}

        {movementsError ? (
          <div className="flex items-center justify-between gap-3 px-5 py-4">
            <p className="text-sm text-tonki-danger">{movementsError}</p>
            <button
              type="button"
              onClick={() => void loadMovements(movements.length ? cursor : null)}
              className="shrink-0 rounded-xl border border-tonki-border px-3 py-1.5 text-xs font-semibold text-tonki-text-secondary hover:bg-tonki-surface-hover"
            >
              Reintentar
            </button>
          </div>
        ) : null}

        {movementsLoading ? (
          <div className="space-y-2 px-5 py-4">
            <div className="h-10 animate-pulse rounded-2xl bg-tonki-surface-hover" />
            <div className="h-10 animate-pulse rounded-2xl bg-tonki-surface-hover" />
          </div>
        ) : cursor && !movementsError ? (
          <div className="px-5 py-4">
            <button
              type="button"
              onClick={() => void loadMovements(cursor)}
              className="w-full rounded-2xl border border-tonki-border-strong px-4 py-2.5 text-sm font-semibold text-tonki-text-secondary transition-colors hover:bg-tonki-surface-hover"
            >
              Cargar más
            </button>
          </div>
        ) : null}
      </section>
    </main>
  );
}
