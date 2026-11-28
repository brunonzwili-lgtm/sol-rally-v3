// Bundle browser.js -> wasm/web/auth.js with the Supabase settings from
// .env inlined as string literals. Missing .env is fine: the module then
// builds unconfigured and reports "no_backend" at runtime instead of
// failing the build.
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

let env = {};
try {
  const raw = await readFile(join(here, ".env"), "utf8");
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) {
  console.warn("solrally_js/.env not found, bundling unconfigured");
}

await build({
  entryPoints: [join(here, "browser.js")],
  bundle: true,
  format: "esm",
  outfile: join(here, "..", "wasm", "web", "auth.js"),
  define: {
    __SUPABASE_URL__: JSON.stringify(env.SUPABASE_URL || ""),
    __SUPABASE_ANON_KEY__: JSON.stringify(env.SUPABASE_ANON_KEY || ""),
  },
  logLevel: "info",
});
