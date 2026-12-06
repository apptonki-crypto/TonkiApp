"use client";

import type { AssetFunds } from "src/lib/wallet/funds";
import { formatFundsAmount } from "src/lib/wallet/fundsMessage";

type Props = {
  /** Códigos habilitados (`XLM`, `USDC`); el primero es el predeterminado. */
  assets: string[];
  value: string;
  onChange: (asset: string) => void;
  disabled?: boolean;
  /** Saldo de la wallet por activo, para mostrarlo bajo cada opción. */
  funds?: AssetFunds[] | null;
};

/**
 * Selector del activo con el que se paga, con el saldo de la wallet en cada uno.
 * Con un solo activo muestra solo el saldo.
 */
export function PayAssetPicker({ assets, value, onChange, disabled, funds }: Props) {
  const fundsOf = (code: string) => funds?.find((f) => f.asset_code === code);
  const balanceLine = (code: string) => {
    const f = fundsOf(code);
    if (!f || f.available === null) return null;
    return (
      <span
        className={`block text-[11px] font-medium ${
          f.enough === false ? "text-red-600" : "text-tonki-text-muted"
        }`}
      >
        Tienes {formatFundsAmount(f.available)} {code}
      </span>
    );
  };

  if (assets.length < 2) {
    const line = balanceLine(value);
    return line ? <p className="text-xs">{line}</p> : null;
  }

  return (
    <div role="radiogroup" aria-label="Pagar con" className="space-y-1.5">
      <p className="text-xs font-semibold text-tonki-text-muted">Pagar con</p>
      <div className="flex gap-1 rounded-xl border border-tonki-border bg-tonki-canvas p-1">
        {assets.map((code) => {
          const selected = code === value;
          return (
            <button
              key={code}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(code)}
              className={`flex-1 rounded-lg px-3 py-2 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? "bg-tonki-accent text-tonki-accent-fg"
                  : "text-tonki-text-secondary hover:bg-tonki-accent/10"
              }`}
            >
              {code}
              {selected ? null : balanceLine(code)}
            </button>
          );
        })}
      </div>
      {balanceLine(value)}
    </div>
  );
}
