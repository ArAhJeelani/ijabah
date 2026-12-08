import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cityMiddleware } from "./server/cities.mjs";
import { offlineBuild } from "./pwa/build.mjs";
import { librarySeo } from "./scripts/library-seo";
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    offlineBuild(),
    librarySeo(loadEnv(mode, process.cwd(), "VITE_SITE_URL").VITE_SITE_URL ?? ""),
    {
      name: "ijabah-timetables",
      configureServer(server) {
        server.middlewares.use(cityMiddleware);
      },
      configurePreviewServer(server) {
        server.middlewares.use(cityMiddleware);
      },
    },
  ],
}));
