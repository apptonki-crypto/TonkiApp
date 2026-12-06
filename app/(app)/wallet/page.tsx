import type { Metadata } from "next";

import { WalletView } from "./WalletView";

export const metadata: Metadata = {
  title: "Tonki — Wallet",
  description: "Saldos y movimientos de tu wallet de Stellar.",
};

export default function WalletPage() {
  return <WalletView />;
}
