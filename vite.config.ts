import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
export default defineConfig({
  plugins: [react(), {
    name: "precompress",
    apply: "build",
    writeBundle(options, bundle) {
      for (const [name, file] of Object.entries(bundle)) {
        if (!/^assets\/.*\.(?:js|css)$/.test(name)) continue;
        const source = file.type === "chunk" ? file.code : file.source;
        writeFileSync(join(options.dir!, `${name}.br`), brotliCompressSync(source));
        writeFileSync(join(options.dir!, `${name}.gz`), gzipSync(source, { level: 9 }));
      }
    },
  }, {
    name: "preload-home",
    apply: "build",
    transformIndexHtml: { order: "post", handler(_html, { bundle, chunk }) {
      const chunks = Object.values(bundle!).filter(file => file.type === "chunk");
      const home = chunks.find(file => file.facadeModuleId?.endsWith("/src/Home.tsx"))!;
      const scripts = new Set([home.fileName, ...home.imports]), styles = new Set<string>();
      for (const file of chunks) if (scripts.has(file.fileName) && file !== chunk) for (const css of file.viteMetadata!.importedCss) styles.add(css);
      scripts.delete(chunk!.fileName);
      return [
        ...[...scripts].map(name => ({ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `/${name}` }, injectTo: "head" as const })),
        ...[...styles].map(name => ({ tag: "link", attrs: { rel: "preload", as: "style", crossorigin: true, href: `/${name}` }, injectTo: "head" as const })),
      ];
    } },
  }],
  css: { postcss: { plugins: [{ postcssPlugin: "ui-zoom", Once(root) {
    root.walkDecls(decl => { decl.value = decl.value.replace(/(-?\d*\.?\d+)(dvh|svh|lvh|vh|dvw|svw|lvw|vw)\b/g, "calc($1$2 / var(--ui-zoom, 1))"); });
  } }] } },
  resolve: { alias: { "@mediabunny/ac3/wasm": fileURLToPath(new URL("node_modules/@mediabunny/ac3/dist/modules/build/ac3.js", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:4174" },
  },
  build: {
    target: "es2020",
    rollupOptions: { output: { manualChunks(id) {
      if (/node_modules\/(mpg123-decoder|@wasm-audio-decoders|@eshaz|simple-yenc)\//.test(id)) return 'mpeg-audio-decoder';
      if (id.includes('/node_modules/mediabunny/')) return 'media-demux';
    } } },
  },
});
