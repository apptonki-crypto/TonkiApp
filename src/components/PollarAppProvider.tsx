"use client";

import { PollarProvider, usePollar } from "@pollar/react";
import {
  createContext,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  readPollarNetwork,
  readPollarPublishableKey,
} from "src/lib/auth/pollarPublicConfig";

type PollarActions = {
  logout: () => void;
};

const PollarActionsContext = createContext<PollarActions>({
  logout: () => {},
});

const PollarReadyContext = createContext(false);

function PollarActionsBridge({ children }: { children: ReactNode }) {
  const { logout } = usePollar();
  const value = useMemo(() => ({ logout }), [logout]);
  return (
    <PollarActionsContext.Provider value={value}>
      <PollarReadyContext.Provider value={true}>
        {children}
      </PollarReadyContext.Provider>
    </PollarActionsContext.Provider>
  );
}

export function usePollarLogout(): () => void {
  return useContext(PollarActionsContext).logout;
}

export function usePollarReady(): boolean {
  return useContext(PollarReadyContext);
}

function subscribeNoop(): () => void {
  return () => {};
}

export function PollarAppProvider({ children }: { children: ReactNode }) {
  const apiKey = readPollarPublishableKey();
  // false en el servidor y en la hidratación, true después en el cliente.
  const mounted = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false
  );

  if (!apiKey || !mounted) {
    return (
      <PollarReadyContext.Provider value={false}>
        {children}
      </PollarReadyContext.Provider>
    );
  }

  return (
    <PollarProvider
      client={{ apiKey, stellarNetwork: readPollarNetwork() }}
    >
      <PollarActionsBridge>{children}</PollarActionsBridge>
    </PollarProvider>
  );
}
