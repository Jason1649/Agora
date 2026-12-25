// Copies the reader's static files into cloudflare/dist, with their security
// headers. Node only; run before wrangler dev or deploy.
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { page } from "../assets.ts";
import { headers } from "../http.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
export function build(out = join(root, "cloudflare", "dist")) {
  rmSync(out, { recursive: true, force: true });
  const fonts = readdirSync(join(root, "node_modules/katex/dist/fonts"))
    .filter((f) => f.endsWith(".woff2"))
    .map((f) => "/katex/fonts/" + f);
  const web = readdirSync(join(root, "web")).map((f) =>
    f === "index.html" ? "/" : "/" + f,
  );
  for (const path of [
    ...web,
    "/katex/katex.min.js",
    "/katex/katex.min.css",
    ...fonts,
  ]) {
    const found = page(path);
    if (!found) continue;
    const to = join(out, path === "/" ? "index.html" : path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(found.file, to);
  }
  for (const f of ["connections.html", "connections.js"])
    copyFileSync(join(root, "cloudflare/public", f), join(out, f));
  writeFileSync(
    join(out, "_headers"),
    "/*\n" +
      Object.entries(headers)
        // Static files may be revalidated; API answers are never stored.
        .map(
          ([k, v]) =>
            "  " + k + ": " + (k === "Cache-Control" ? "no-cache" : v),
        )
        .join("\n") +
      "\n",
  );
}
if (import.meta.main) build();
