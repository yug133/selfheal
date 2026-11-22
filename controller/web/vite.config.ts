import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev`       proxies the API to a running controller (CONTROLLER env var, default the lab address).
// `npm run dev:mock`  serves the captured fixtures instead; the mock lives only in the dev server and is
//                     never part of `npm run build`.
export default defineConfig(async ({ command, mode }) => {
  const plugins: PluginOption[] = [react()];
  const useMock = command === "serve" && mode === "mock";
  if (useMock) {
    const { mockApi } = await import("./mock/plugin.ts");
    plugins.push(mockApi());
  }
  const target = process.env.CONTROLLER ?? "http://192.168.122.1:8001";
  return {
    plugins,
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: useMock ? undefined : { "/api": { target, changeOrigin: false } },
    },
    build: { outDir: "dist", assetsDir: "assets", emptyOutDir: true, sourcemap: false },
  };
});
