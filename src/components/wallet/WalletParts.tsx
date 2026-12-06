"use client";

import { useState } from "react";

import { IconCheck, IconCopy, IconExternal } from "src/components/profile/icons";
import { formatAssetAmount, formatMxn, shortAddress } from "src/lib/wallet/format";
import type { WalletBalance, WalletSummary } from "src/lib/wallet/types";

const ASSET_NAMES: Record<string, string> = {
  XLM: "Stellar Lumens",
  USDC: "USD Coin",
  EURC: "Euro Coin",
};

export function NetworkBadge({ network }: { network: WalletSummary["network"] }) {
  const main = network === "mainnet";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
        main
          ? "bg-emerald-500/15 text-emerald-300"
          : "bg-tonki-accent/15 text-tonki-accent"
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${main ? "bg-emerald-400" : "bg-tonki-accent"}`} />
      {main ? "Mainnet" : "Testnet"}
    </span>
  );
}

function AssetCoin({ code }: { code: string }) {
  const native = code === "XLM";
  return (
    <span
      aria-hidden="true"
      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
        native
          ? "bg-tonki-accent text-tonki-accent-fg"
          : "border border-tonki-border-strong bg-tonki-surface-hover text-tonki-text"
      }`}
    >
      {code.slice(0, 4)}
    </span>
  );
}

export function BalanceList({ balances }: { balances: WalletBalance[] }) {
  return (
    <ul className="divide-y divide-tonki-border">
      {balances.map((b) => (
        <li
          key={`${b.asset_code}:${b.asset_issuer ?? "native"}`}
          className="flex items-center gap-3 py-3"
        >
          <AssetCoin code={b.asset_code} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-tonki-text">{b.asset_code}</p>
            <p className="truncate text-xs text-tonki-text-muted">
              {ASSET_NAMES[b.asset_code] ?? (b.asset_issuer ? shortAddress(b.asset_issuer) : "")}
            </p>
          </div>
          <div className="text-right">
            <p className="font-semibold tabular-nums text-tonki-text">
              {formatAssetAmount(b.amount)}
            </p>
            <p className="text-xs tabular-nums text-tonki-text-muted">
              {b.mxn_value === null ? "Sin tipo de cambio" : `≈ ${formatMxn(b.mxn_value)}`}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AddressRow({
  address,
  explorerUrl,
}: {
  address: string;
  explorerUrl: string;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="flex items-center gap-2 rounded-2xl border border-tonki-border bg-tonki-surface px-3 py-2">
      <span className="min-w-0 flex-1 truncate font-mono text-sm text-tonki-text-secondary" title={address}>
        {shortAddress(address)}
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-tonki-text-secondary transition-colors hover:bg-tonki-surface-hover"
      >
        {copied ? <IconCheck className="h-3.5 w-3.5" /> : <IconCopy className="h-3.5 w-3.5" />}
        {copied ? "Copiada" : "Copiar"}
      </button>
      <a
        href={`${explorerUrl}/account/${address}`}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-tonki-text-secondary transition-colors hover:bg-tonki-surface-hover"
      >
        <IconExternal className="h-3.5 w-3.5" />
        Explorador
      </a>
    </div>
  );
}

/** Estados sin saldos que mostrar: sin wallet o cuenta todavía sin activar. */
export function WalletEmptyNotice({ wallet }: { wallet: WalletSummary }) {
  if (!wallet.address) {
    return (
      <p className="rounded-2xl bg-tonki-surface-hover px-4 py-3 text-sm text-tonki-text-secondary">
        Tu cuenta todavía no tiene una wallet de Stellar. Se crea al iniciar sesión con Pollar.
      </p>
    );
  }
  return (
    <p className="rounded-2xl bg-tonki-surface-hover px-4 py-3 text-sm text-tonki-text-secondary">
      Tu wallet aún no está activa en Stellar. Se activa cuando recibe su primer depósito de
      XLM (mínimo 1 XLM).
    </p>
  );
}
