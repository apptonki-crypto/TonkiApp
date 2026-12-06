"use client";

import { usePollar } from "@pollar/react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  AIRDROP_ASSET_CODES,
  AIRDROP_CRITERIA,
  AIRDROP_CRITERIA_LABELS,
  type AirdropAssetCode,
  type AirdropCriteria,
} from "src/lib/airdrop/constants";
import { usePollarReady } from "src/components/PollarAppProvider";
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
  "inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-tonki-accent px-5 text-sm font-semibold text-tonki-accent-fg shadow-sm transition hover:-translate-y-px hover:bg-tonki-accent-hover disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60";
const FIELD =
  "mt-1.5 w-full rounded-xl border border-tonki-border bg-tonki-canvas px-3 py-2.5 text-sm font-normal normal-case tracking-normal text-tonki-text outline-none transition focus:border-tonki-accent focus:bg-white focus:ring-2 focus:ring-tonki-accent/40";
const LABEL = "block text-xs font-semibold uppercase tracking-wide text-tonki-text-muted";
const CARD =
  "rounded-3xl border border-tonki-border bg-white shadow-[0_10px_30px_-22px_rgba(45,33,13,0.45)]";

const fmt = (n: number) => n.toLocaleString("es", { maximumFractionDigits: 7 });
const shortWallet = (w: string) => (w.length <= 16 ? w : `${w.slice(0, 6)}…${w.slice(-6)}`);

type Form = {
  amount: string;
  asset: AirdropAssetCode;
  criteria: AirdropCriteria;
  scheduled_date: string;
  scheduled_end_date: string;
  periodicity_months: string;
  max_users: string;
};

function scoreLabel(criteria: AirdropCriteria): string {
  return criteria === "visits" ? "Visitas" : criteria === "spent" ? "Consumo (MXN)" : "Tonkis";
}

function SectionTitle({ title, hint, right }: { title: string; hint?: string; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span aria-hidden className="tonki-hex-cell h-6 w-5 shrink-0 bg-tonki-accent" />
      <div className="min-w-0 flex-1">
        <h2 className="text-base font-bold tracking-tight text-tonki-text">{title}</h2>
        {hint ? <p className="text-xs text-tonki-text-muted">{hint}</p> : null}
      </div>
      {right}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-tonki-border bg-white/80 px-4 py-3 backdrop-blur-sm">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-tonki-text-muted">{label}</p>
      <p className="mt-0.5 truncate text-xl font-bold tabular-nums text-tonki-text">{value}</p>
      {sub ? <p className="truncate text-xs text-tonki-text-muted">{sub}</p> : null}
    </div>
  );
}

export default function AdminAirdropPage() {
  // usePollar solo existe dentro de PollarProvider, que se monta en el cliente.
  const ready = usePollarReady();
  if (!ready) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-tonki-text-muted">
        Cargando…
      </div>
    );
  }
  return <AdminAirdropContent />;
}

function AdminAirdropContent() {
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

  const [previewing, setPreviewing] = useState(false);
  const loadedKey = useRef("");
  const previewSeq = useRef(0);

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
      loadedKey.current = `${d.criteria}|${d.max_users || 10}`;
      setForm((prev) =>
        prev ?? {
          amount: d.amount > 0 ? String(d.amount) : "",
          asset: d.asset,
          criteria: d.criteria,
          scheduled_date: formatAirdropDateInput(d.scheduled_date),
          scheduled_end_date: formatAirdropDateInput(d.scheduled_end_date),
          periodicity_months: String(d.periodicity_months ?? 0),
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

  // Al cambiar quién participa, cómo se reparte o el máximo, recarga la lista (sin guardar).
  const previewKey = form ? `${form.criteria}|${Number(form.max_users) || 10}` : "";
  useEffect(() => {
    if (!form || previewKey === loadedKey.current) return;
    const seq = ++previewSeq.current;
    setPreviewing(true);
    const timer = setTimeout(async () => {
      const res = await fetchAdminAirdrop({
        networkErrorMessage: "No se pudo actualizar la lista",
        preview: {
          criteria: form.criteria,
          max_users: Number(form.max_users) > 0 ? Number(form.max_users) : undefined,
        },
      });
      if (seq !== previewSeq.current) return;
      setPreviewing(false);
      if (!res.ok) {
        setNotice(res.error);
        return;
      }
      loadedKey.current = previewKey;
      setData((prev) => (prev ? { ...prev, users: res.data.users } : prev));
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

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
      audience: "hive",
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
    return (
      <main className="flex flex-col items-center gap-3 px-4 py-20 text-center text-sm text-tonki-text-muted">
        <span aria-hidden className="tonki-hex-cell h-9 w-8 animate-pulse bg-tonki-accent" />
        Cargando airdrop…
      </main>
    );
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

  const dirty =
    Number(form.amount) !== data.amount ||
    form.asset !== data.asset ||
    form.criteria !== data.criteria ||
    Number(form.periodicity_months) !== (data.periodicity_months ?? 0) ||
    (Number(form.max_users) || 10) !== (data.max_users || 10);
  const canSend = data.amount > 0 && data.users.length > 0 && !dirty && !previewing;
  const criteria = form.criteria;
  const scoreOf = (u: AirdropPagePayload["users"][number]) =>
    criteria === "visits"
      ? String(u.visits ?? 0)
      : criteria === "spent"
        ? fmt(u.spent ?? 0)
        : u.tonkis.toLocaleString("es");

  const distributable = data.amount * 0.98;
  const maxPercent = Math.max(1, ...data.users.map((u) => u.fund_percent));
  const explorerNet = process.env.NEXT_PUBLIC_POLLAR_NETWORK === "testnet" ? "testnet" : "public";

  return (
    <main className="mx-auto w-full max-w-3xl space-y-5 px-4 pb-12 pt-6 sm:px-6">
      <header className="relative overflow-hidden rounded-3xl border border-tonki-border bg-gradient-to-br from-tonki-surface-hover/70 via-tonki-canvas to-tonki-canvas px-5 py-6 sm:px-6">
        <div
          aria-hidden
          className="tonki-hex-light tonki-mask-fade pointer-events-none absolute inset-y-0 right-0 w-2/3"
        />
        <div className="relative flex items-center gap-3">
          <span aria-hidden className="tonki-hex-cell h-11 w-10 shrink-0 bg-tonki-accent shadow-sm" />
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-tonki-text">Airdrop</h1>
            <p className="text-sm text-tonki-text-muted">
              Reparte un fondo entre tus clientes más activos
              {data.source_public_key ? (
                <>
                  {" · se firma con "}
                  <span className="font-mono text-xs">{shortWallet(data.source_public_key)}</span>
                </>
              ) : null}
            </p>
          </div>
        </div>
        <div className="relative mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Fondo" value={`${fmt(data.amount)} ${data.asset}`} />
          <Stat label="Se reparte" value={fmt(distributable)} sub="98 % del fondo" />
          <Stat label="Clientes" value={String(data.users.length)} sub={`máx. ${form.max_users || 10}`} />
          <Stat label="Criterio" value={scoreLabel(criteria)} sub="Clientes en tu colmena" />
        </div>
      </header>

      <section className={`${CARD} space-y-5 p-5 sm:p-6`}>
        <SectionTitle title="Configuración" hint="Define cuánto, para quién y cómo se reparte" />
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
            Frecuencia
            <select className={FIELD} value={form.periodicity_months}
              onChange={(e) => set("periodicity_months", e.target.value)}>
              <option value="0">Una sola vez</option>
              {[1, 2, 3, 6, 12].map((m) => (
                <option key={m} value={m}>{m === 1 ? "Cada mes" : `Cada ${m} meses`}</option>
              ))}
            </select>
          </label>
          <label className={LABEL}>
            Máx. clientes
            <input className={FIELD} type="number" min="1" value={form.max_users}
              onChange={(e) => set("max_users", e.target.value)} />
          </label>
        </div>
        <p className="rounded-2xl bg-tonki-surface-hover/50 px-4 py-3 text-xs leading-relaxed text-tonki-text-secondary">
          Se reparte el 98 % del monto; 1 % es comisión de Tonki y 1 % queda para la red. Solo
          participan clientes con wallet que ya desbloquearon tu negocio en su colmena (QR o consumo).
          {Number(form.periodicity_months) > 0
            ? " La frecuencia es una guía: cada envío lo confirmas tú con el botón de abajo."
            : ""}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={BUTTON} disabled={saving} onClick={() => void save()}>
            {saving ? "Guardando…" : "Guardar configuración"}
          </button>
          {notice ? (
            <span role="status" className="text-sm font-medium text-tonki-text-secondary">{notice}</span>
          ) : null}
        </div>
      </section>

      <section className={`${CARD} overflow-hidden`}>
        <div className="px-5 pb-3 pt-5 sm:px-6">
          <SectionTitle
            title="Quién recibe"
            hint={`Ordenado por ${scoreLabel(criteria).toLowerCase()}`}
            right={
              <span className="rounded-full bg-tonki-accent/25 px-3 py-1 text-xs font-bold tabular-nums text-tonki-text">
                {data.users.length}
              </span>
            }
          />
        </div>
        {data.users.length === 0 ? (
          <div className="mx-5 mb-5 rounded-2xl border border-dashed border-tonki-border-strong px-4 py-8 text-center sm:mx-6">
            <span aria-hidden className="tonki-hex-cell mx-auto block h-9 w-8 bg-tonki-surface-hover" />
            <p className="mt-3 text-sm text-tonki-text-muted">
              Todavía no hay clientes con wallet que cumplan el criterio.
            </p>
          </div>
        ) : (
          <ul className={`divide-y divide-tonki-border border-t border-tonki-border transition-opacity ${previewing ? "opacity-50" : ""}`}>
            {data.users.map((u, idx) => {
              const hasWallet = Boolean(u.wallet_address?.trim());
              return (
                <li key={u.user_id} className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-tonki-canvas sm:px-6">
                  <span
                    className={`tonki-hex-cell flex h-10 w-9 shrink-0 items-center justify-center text-xs font-bold ${
                      idx === 0 ? "bg-tonki-accent text-tonki-accent-fg" : "bg-tonki-surface-hover text-tonki-text-secondary"
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="truncate text-sm font-semibold text-tonki-text">{u.name}</p>
                      <p className="shrink-0 text-sm font-bold tabular-nums text-tonki-text">
                        {u.fund_percent.toFixed(2)}%
                      </p>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-tonki-surface-hover">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-tonki-accent to-tonki-cta"
                        style={{ width: `${Math.max(2, (u.fund_percent / maxPercent) * 100)}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-tonki-text-muted">
                      <span className="tabular-nums">
                        {scoreLabel(criteria)}: <span className="font-semibold text-tonki-text-secondary">{scoreOf(u)}</span>
                      </span>
                      {hasWallet ? (
                        <span className="font-mono">{shortWallet(u.wallet_address!.trim())}</span>
                      ) : (
                        <span className="rounded-full bg-tonki-danger/10 px-2 py-0.5 font-semibold text-tonki-danger">
                          Sin wallet
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="space-y-3 border-t border-tonki-border bg-tonki-canvas px-5 py-5 sm:px-6">
          {dirty ? (
            <p className="text-sm text-tonki-text-secondary">
              {form.asset !== data.asset
                ? `Elegiste ${form.asset}, pero lo guardado es ${data.asset}. `
                : ""}
              Tienes cambios sin guardar: guarda la configuración para poder enviar.
            </p>
          ) : null}
          {sendError ? (
            <p role="alert" className="rounded-xl bg-tonki-danger/10 px-4 py-3 text-sm text-tonki-danger">
              {sendError}
            </p>
          ) : null}
          {sent ? (
            <p className="rounded-xl bg-tonki-accent/20 px-4 py-3 text-sm text-tonki-text">
              Airdrop enviado.{" "}
              <a href={sent.url} target="_blank" rel="noreferrer" className="font-semibold underline">
                Ver transacción ({sent.hash.slice(0, 8)}…)
              </a>
            </p>
          ) : null}
          <button
            type="button"
            className="inline-flex h-12 w-full items-center justify-center rounded-xl bg-tonki-cta px-5 text-sm font-bold text-tonki-cta-fg shadow-sm transition hover:-translate-y-px hover:bg-tonki-cta-hover disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!canSend || sending}
            onClick={() => void sendNow()}
            title={canSend ? "Firma con tu wallet Pollar" : "Necesitas monto, clientes y wallets completas"}
          >
            {sending ? sendStatus || "Enviando…" : `Enviar ${fmt(distributable)} ${data.asset}`}
          </button>
        </div>
      </section>

      <section className={`${CARD} overflow-hidden`}>
        <div className="px-5 pb-3 pt-5 sm:px-6">
          <SectionTitle title="Historial" hint="Airdrops que ya enviaste" />
        </div>
        {history.length === 0 ? (
          <div className="mx-5 mb-5 rounded-2xl border border-dashed border-tonki-border-strong px-4 py-8 text-center sm:mx-6">
            <span aria-hidden className="tonki-hex-cell mx-auto block h-9 w-8 bg-tonki-surface-hover" />
            <p className="mt-3 text-sm text-tonki-text-muted">Aún no has enviado ningún airdrop.</p>
          </div>
        ) : (
          <ul className="divide-y divide-tonki-border border-t border-tonki-border">
            {history.map((log) => (
              <li key={log.log_id} className="flex items-center gap-3 px-5 py-3.5 text-sm transition-colors hover:bg-tonki-canvas sm:px-6">
                <span
                  aria-hidden
                  className={`tonki-hex-cell flex h-9 w-8 shrink-0 items-center justify-center text-sm font-bold ${
                    log.success ? "bg-tonki-accent text-tonki-accent-fg" : "bg-tonki-danger/15 text-tonki-danger"
                  }`}
                >
                  {log.success ? "✓" : "!"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-tonki-text">
                    {fmt(log.total_amount)} {log.asset ?? ""}
                    <span className="font-normal text-tonki-text-muted"> · {log.users_involved} cliente(s)</span>
                  </p>
                  <p className="truncate text-xs text-tonki-text-muted">
                    {new Date(log.executed_at).toLocaleString("es")}
                    {log.success ? "" : ` · Falló: ${log.error_message ?? "error"}`}
                  </p>
                </div>
                {log.success && log.transaction_hash ? (
                  <a
                    href={`https://stellar.expert/explorer/${explorerNet}/tx/${log.transaction_hash}`}
                    target="_blank" rel="noreferrer"
                    className="shrink-0 rounded-full border border-tonki-border px-3 py-1 text-xs font-semibold text-tonki-text-secondary transition-colors hover:border-tonki-border-strong hover:bg-tonki-surface-hover"
                  >
                    Ver ↗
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
