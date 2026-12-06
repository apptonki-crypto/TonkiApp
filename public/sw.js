// Service worker mínimo: habilita la instalación como PWA. No cachea nada (los datos son siempre en vivo).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
