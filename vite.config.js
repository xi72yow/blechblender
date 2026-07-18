import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

export default defineConfig({
  plugins: [
    // ship the onnxruntime wasm binaries + their glue loaders locally so
    // detection stays fully client-side (no external CDN)
    viteStaticCopy({
      targets: [{ src: "node_modules/onnxruntime-web/dist/ort-wasm-*.{wasm,mjs}", dest: "ort" }],
    }),
  ],
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  server: {
    host: true,
    port: 5173,
  },
  build: {
    target: "es2022",
  },
});
