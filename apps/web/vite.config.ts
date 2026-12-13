import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * `react-dom/server` resolves to `server.edge.js` on workerd, which bundles two renderers: the
 * streaming one Start uses and the legacy `renderToString` one nothing here calls (~190 kB of the
 * Worker entry). Production SSR gets the streaming renderer alone; a stray `renderToString` import
 * then fails the build instead of shipping. Dev keeps the stock module and its development build.
 */
function streamingReactDomServer(): Plugin {
  const id = "\0react-dom-server-streaming";
  // The cjs files are not in react-dom's `exports`, so locate them from its package.json.
  const edge = join(dirname(createRequire(import.meta.url).resolve("react-dom/package.json")), "cjs/react-dom-server.edge.production.js");
  return {
    name: "streaming-react-dom-server",
    enforce: "pre",
    apply: "build",
    applyToEnvironment: (env) => env.name === "ssr",
    resolveId: (source) => (source === "react-dom/server" || source === "react-dom/server.edge" ? id : null),
    load: (source) =>
      source === id
        ? [
            `import { renderToReadableStream, resume, version } from ${JSON.stringify(edge)};`,
            "export { renderToReadableStream, resume, version };",
            "export default { renderToReadableStream, resume, version };",
          ].join("\n")
        : null,
  };
}

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [streamingReactDomServer(), cloudflare({ viteEnvironment: { name: "ssr" } }), tailwindcss(), tanstackStart(), react()],
});
