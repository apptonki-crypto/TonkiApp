"use client";

import { usePollar } from "@pollar/react";
import { useCallback, useEffect, useState } from "react";

import {
  AIRDROP_ASSET_CODES,
  AIRDROP_AUDIENCES,
  AIRDROP_AUDIENCE_LABELS,
  AIRDROP_CRITERIA,
  AIRDROP_CRITERIA_LABELS,
  type AirdropAssetCode,
  type AirdropAudience,
  type AirdropCriteria,
} from "src/lib/airdrop/constants";
import { fetchAdminAirdrop } from "src/lib/airdrop/fetchAdminAirdropClient";
import { fetchAirdropHistory } from "src/lib/airdrop/fetchAirdropHistoryClient";
import { saveAirdropConfig } from "src/lib/airdrop/fetchAirdropConfigClient";
import {
  confirmAdminAirdrop,
  prepareAdminAirdrop,
} from "src/lib/airdrop/fetchSendAirdropClient";
import { formatAirdropDateInput } from "src/lib/airdrop/schemas";
import type {
  AirdropHistoryLogRecord,
  AirdropPagePayload,
} from "src/lib/airdrop/types";

const BUTTON =
  "inline-flex h-10 items-center justify-center rounded-xl bg-tonki-accent px-4 text-sm font-semibold text-tonki-accent-fg transition-colors hover:bg-tonki-accent-hover disabled:cursor-not-allowed disabled:opacity-60";
const FIELD =
  "mt-1 w-full rounded-xl border border-tonki-border bg-white px-3 py-2 text-sm text-tonki-text";
const LABEL = "block text-xs font-semibold uppercase tracking-wide text-tonki-text-muted";

const fmt = (n: number) => n.toLocaleString("es", { maximumFractionDigits: 7 });
const shortWallet = (w: string) => (w.length <= 16 ? w : `${w.slice(0, 6)}…${w.slice(-6)}`);

type Form = {
  amount: string;
  asset: AirdropAssetCode;
  criteria: AirdropCriteria;
  audience: AirdropAudience;
  scheduled_date: string;
  scheduled_end_date: string;
  periodicity_months: string;
  max_users: string;
};

function scoreLabel(criteria: AirdropCriteria): string {
  return criteria === "visits" ? "Visitas" : criteria === "spent" ? "Consumo (MXN)" : "Tonkis";
}

export default function AdminAirdropPage() {
  const { signAndSubmitTx, isAuthenticated } = usePollar();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<AirdropPagePayload | null>(null);
  const [history, setHistory] = useState<AirdropHistoryLogRecord[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendStatus, setSendStatus] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ url: string; hash: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [page, hist] = await Promise.all([
      fetchAdminAirdrop({ networkErrorMessage: "No se pudo cargar el airdrop" }),
      fetchAirdropHistory({ networkErrorMessage: "No se pudo cargar el historial" }),
    ]);
    if (!page.ok) {
      setError(page.error);
    } else {
      setError(null);
      setData(page.data);
      const d = page.data;
      setForm((prev) =>
        prev ?? {
          amount: d.amount > 0 ? String(d.amount) : "",
          asset: d.asset,
          criteria: d.criteria,
          audience: d.audience,
          scheduled_date: formatAirdropDateInput(d.scheduled_date),
          scheduled_end_date: formatAirdropDateInput(d.scheduled_end_date),
          periodicity_months: String(d.periodicity_months || 1),
          max_users: String(d.max_users || 10),
        }
      );
    }
    if (hist.ok) setHistory(hist.data.logs);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => (f ? { ...f, [key]: value } : f));

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setNotice(null);
    const result = await saveAirdropConfig({
      amount: Number(form.amount),
      asset: form.asset,
      criteria: form.criteria,
      audience: form.audience,
      scheduled_date: form.scheduled_date,
      scheduled_end_date: form.scheduled_end_date,
      periodicity_months: Number(form.periodicity_months),
      max_users: Number(form.max_users),
    });
    setSaving(false);
    if (!result.ok) {
      setNotice(result.error);
      return;
    }
    setNotice("Configuración guardada");
    await load();
  };

  const sendNow = async () => {
    setSendError(null);
    setSent(null);
    setSending(true);
    try {
      if (!isAuthenticated) {
        setSendError("Inicia sesión con Pollar para firmar el airdrop.");
        return;
      }
      setSendStatus("Preparando transacción…");
      const prepared = await prepareAdminAirdrop();
      if (!prepared.ok) {
        setSendError(prepared.error);
        return;
      }
      setSendStatus("Firmando con tu wallet Pollar…");
      const outcome = await signAndSubmitTx(prepared.data.unsigned_xdr);
      if (outcome.status === "cosign_pending") {
        setSendError("Tu wallet requiere cofirma para enviar este airdrop.");
        return;
      }
      if (outcome.status === "error") {
        setSendError(outcome.details ?? outcome.message ?? "No se pudo firmar el airdrop.");
        return;
      }
      setSendStatus("Confirmando en la red Stellar…");
      const confirmed = await confirmAdminAirdrop(outcome.hash);
      if (!confirmed.ok) {
        setSendError(confirmed.error);
        return;
      }
      setSent({ url: confirmed.data.horizon_url, hash: confirmed.data.transaction_hash });
      await load();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "No se pudo enviar el airdrop");
    } finally {
      setSending(false);
      setSendStatus("");
    }
  };

  if (loading && !data) {
    return <main className="px-4 py-14 text-center text-sm text-tonki-text-muted">Cargando airdrop…</main>;
  }
  if (!data || !form) {
    return (
      <main className="px-4 py-14 text-center">
        <p className="text-sm text-tonki-danger">{error ?? "Sin datos"}</p>
        <button type="button" onClick={() => void load()} className={`${BUTTON} mt-4`}>
          Reintentar
        </button>
      </main>
    );
  }

  const canSend =
    data.amount > 0 &&
    data.users.length > 0 &&
    data.users.every((u) => Boolean(u.wallet_address?.trim()));
  const scoreOf = (u: AirdropPagePayload["users"][number]) =>
    data.criteria === "visits"
      ? String(u.visits ?? 0)
      : data.criteria === "spent"
        ? fmt(u.spent ?? 0)
        : u.tonkis.toLocaleString("es");

  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 px-4 pb-10 pt-6 sm:px-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-tonki-text">Airdrop</h1>
        <p className="mt-1 text-sm text-tonki-text-muted">
          Reparte un fondo entre tus clientes más activos. Se firma con tu wallet Pollar
          {data.source_public_key ? ` (${shortWallet(data.source_public_key)})` : ""}.
        </p>
      </header>

      <section className="space-y-4 rounded-3xl border border-tonki-border bg-white p-5">
        <h2 className="text-sm font-bold uppercase tracking-wider text-tonki-text-muted">Configuración</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={LABEL}>
            Monto
            <input className={FIELD} type="number" min="0" step="any" value={form.amount}
              onChange={(e) => set("amount", e.target.value)} />
          </label>
          <label className={LABEL}>
            Activo
            <select className={FIELD} value={form.asset}
              onChange={(e) => set("asset", e.target.value as AirdropAssetCode)}>
              {AIRDROP_ASSET_CODES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            Quién participa
            <select className={FIELD} value={form.audience}
              onChange={(e) => set("audience", e.target.value as AirdropAudience)}>
              {AIRDROP_AUDIENCES.map((a) => <option key={a} value={a}>{AIRDROP_AUDIENCE_LABELS[a]}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            Cómo se reparte
            <select className={FIELD} value={form.criteria}
              onChange={(e) => set("criteria", e.target.value as AirdropCriteria)}>
              {AIRDROP_CRITERIA.map((c) => <option key={c} value={c}>{AIRDROP_CRITERIA_LABELS[c]}</option>)}
            </select>
          </label>
          <label className={LABEL}>
            Inicio de campaña
            <input className={FIELD} type="date" value={form.scheduled_date}
              onChange={(e) => set("scheduled_date", e.target.value)} />
          </label>
          <label className={LABEL}>
            Fin de campaña
            <input className={FIELD} type="date" value={form.scheduled_end_date}
              onChange={(e) => set("scheduled_end_date", e.target.value)} />
          </label>
          <label className={LABEL}>
            Máx. clientes
            <input className={FIELD} type="number" min="1" value={form.max_users}
              onChange={(e) => set("max_users", e.target.value)} />
          </label>
          <label className={LABEL}>
            Periodicidad (meses)
            <input className={FIELD} type="number" min="1" max="12" value={form.periodicity_months}
              onChange={(e) => set("periodicity_months", e.target.value)} />
          </label>
        </div>
        <p className="text-xs text-tonki-text-muted">
          Se reparte el 98 % del monto; 1 % es comisión de Tonki y 1 % queda para la red. Con
          &quot;colmena&quot; solo entran clientes que ya visitaron tu negocio (QR o consumo).
        </p>
        <div className="flex items-center gap-3">
          <button type="button" className={BUTTON} disabled={saving} onClick={() => void save()}>
            {saving ? "Guardando…" : "Guardar"}
          </button>
          {notice ? <span className="text-sm text-tonki-text-secondary">{notice}</span> : null}
        </div>
      </section>

      <section className="overflow-hidden rounded-3xl border border-tonki-border bg-white">
        <h2 className="px-5 pb-2 pt-4 text-sm font-bold uppercase tracking-wider text-tonki-text-muted">
          Quién recibe ({data.users.length})
        </h2>
        {data.users.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-tonki-text-muted">
            Todavía no hay clientes que cumplan el criterio.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[460px] text-left text-sm">
              <thead>
                <tr className="border-y border-tonki-border bg-tonki-canvas text-xs uppercase text-tonki-text-muted">
                  <th className="px-4 py-2">Cliente</th>
                  <th className="px-4 py-2">Wallet</th>
                  <th className="px-4 py-2">{scoreLabel(data.criteria)}</th>
                  <th className="px-4 py-2">% fondo</th>
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => (
                  <tr key={u.user_id} className="border-b border-tonki-border last:border-0">
                    <td className="px-4 py-2 font-medium text-tonki-text">{u.name}</td>
                    <td className="px-4 py-2 font-mono text-xs text-tonki-text-secondary">
                      {u.wallet_address?.trim() ? shortWallet(u.wallet_address.trim()) : (
                        <span className="text-tonki-danger">Sin wallet</span>
                      )}
                    </td>
                    <td className="px-4 py-2 tabular-nums">{scoreOf(u)}</td>
                    <td className="px-4 py-2 tabular-nums">{u.fund_percent.toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="space-y-3 px-5 py-4">
          {sendError ? <p className="text-sm text-tonki-danger">{sendError}</p> : null}
          {sent ? (
            <p className="text-sm text-tonki-text">
              Airdrop enviado.{" "}
              <a href={sent.url} target="_blank" rel="noreferrer" className="underline">
                Ver transacción ({sent.hash.slice(0, 8)}…)
              </a>
            </p>
          ) : null}
          <button type="button" className={`${BUTTON} w-full`} disabled={!canSend || sending}
            onClick={() => void sendNow()}
            title={canSend ? "Firma con tu wallet Pollar" : "Necesitas monto, clientes y wallets completas"}>
            {sending ? sendStatus || "Enviando…" : "Enviar airdrop"}
          </button>
        </div>
      </section>

      <section className="overflow-hidden rounded-3xl border border-tonki-border bg-white">
        <h2 className="px-5 pb-2 pt-4 text-sm font-bold uppercase tracking-wider text-tonki-text-muted">
          Historial
        </h2>
        {history.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-tonki-text-muted">Aún no has enviado ningún airdrop.</p>
        ) : (
          <ul className="divide-y divide-tonki-border">
            {history.map((log) => (
              <li key={log.log_id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold text-tonki-text">
                    {fmt(log.total_amount)} {log.asset ?? ""} · {log.users_involved} cliente(s)
                  </p>
                  <p className="truncate text-xs text-tonki-text-muted">
                    {new Date(log.executed_at).toLocaleString("es")}
                    {log.success ? "" : ` · Falló: ${log.error_message ?? "error"}`}
                  </p>
                </div>
                {log.success && log.transaction_hash ? (
                  <a
                    href={`https://stellar.expert/explorer/${process.env.NEXT_PUBLIC_POLLAR_NETWORK === "testnet" ? "testnet" : "public"}/tx/${log.transaction_hash}`}
                    target="_blank" rel="noreferrer"
                    className="shrink-0 text-xs font-semibold text-tonki-text-secondary underline"
                  >
                    Ver
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
