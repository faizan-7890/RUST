import { defineConfig } from "vite";
import wasm from "vite-plugin-wasm";

export default defineConfig({
  base: "./",
  plugins: [wasm()],
  worker: {
    format: "es"
  },
  server: {
    port: 3000,
    open: true
  },
  build: {
    // esnext keeps top-level await native, so no TLA transform plugin is needed
    target: "esnext"
  }
});
