"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { fetchWalletSummaryClient } from "src/lib/wallet/fetchWalletClient";
import type { WalletSummary } from "src/lib/wallet/types";

/** Carga los saldos al montar, al pedir `refresh` y al volver a la pestaña. */
export function useWalletSummary() {
  const [wallet, setWallet] = useState<WalletSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    const result = await fetchWalletSummaryClient();
    if (id !== request.current) return;
    setLoading(false);
    if (result.ok) {
      setWallet(result.data);
      setError(null);
    } else {
      setError(result.error);
    }
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    return load();
  }, [load]);

  useEffect(() => {
    const id = ++request.current;
    void (async () => {
      const result = await fetchWalletSummaryClient();
      if (id !== request.current) return;
      setLoading(false);
      if (result.ok) setWallet(result.data);
      else setError(result.error);
    })();

    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      request.current += 1;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  return { wallet, error, loading, refresh };
}
