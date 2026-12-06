import type { Metadata, Viewport } from "next";
import "@pollar/react/styles.css";
import { PollarAppProvider } from "src/components/PollarAppProvider";
import { RegisterServiceWorker } from "src/components/RegisterServiceWorker";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tonki — Recompensas para negocios locales",
  appleWebApp: { capable: true, title: "Tonki", statusBarStyle: "black-translucent" },
  icons: { apple: "/icon-192.png" },
  description:
    "Plataforma de puntos y recompensas para negocios locales. Simple, rápida y enfocada en lealtad.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#202020",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="min-h-screen font-sans antialiased">
        <PollarAppProvider>{children}</PollarAppProvider>
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
