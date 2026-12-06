import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["**/*.test.ts"],
    restoreMocks: true,
    // Los tests no dependen de la red que haya en .env (testnet/mainnet).
    env: { NEXT_PUBLIC_POLLAR_NETWORK: "testnet" },
  },
  resolve: {
    alias: {
      src: path.resolve(__dirname, "src"),
    },
  },
});
