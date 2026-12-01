import { defineConfig } from "vite";

// Two builds from one codebase:
//   npm run build           → dist/            static site + PWA (GitHub Pages)
//   npm run build:artifact  → dist-artifact/   one JS chunk, then scripts/inline-artifact.mjs
//                                              folds everything into one HTML file for a Claude Artifact.
export default defineConfig(({ mode }) => {
  const artifact = mode === "artifact";
  return {
    base: "./",
    clearScreen: false,
    publicDir: artifact ? false : "public",
    worker: { format: "es" },
    build: {
      outDir: artifact ? "dist-artifact" : "dist",
      target: "es2022",
      emptyOutDir: true,
      assetsInlineLimit: artifact ? 100_000_000 : 4096,
      cssCodeSplit: !artifact,
      chunkSizeWarningLimit: 4000,
      rollupOptions: artifact ? { output: { inlineDynamicImports: true } } : {},
    },
  };
});
