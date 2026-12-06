import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Tonki",
    short_name: "Tonki",
    description: "Recompensas para negocios locales.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#202020",
    theme_color: "#202020",
    lang: "es",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
