// The fixed list of files the local host serves beyond the core reader.
const own: Record<string, string> = {
  "/extras.css": "text/css",
  "/files.js": "text/javascript",
  "/math.js": "text/javascript",
  "/tex.js": "text/javascript",
  "/tex-worker.js": "text/javascript",
  "/places.js": "text/javascript",
  "/insights.js": "text/javascript",
  "/usage.html": "text/html",
  "/usage.js": "text/javascript",
};
// The reader's own page, script and style, for hosts that serve them this way.
const core: Record<string, [string, string]> = {
  "/": ["/index.html", "text/html"],
  "/room.js": ["/room.js", "text/javascript"],
  "/style.css": ["/style.css", "text/css"],
};
export function page(path: string) {
  if (Object.hasOwn(core, path))
    return {
      type: core[path][1] + "; charset=UTF-8",
      file: new URL("../web" + core[path][0], import.meta.url),
    };
  return asset(path);
}
// KaTeX comes from the installed package, never from a CDN.
const katex = new URL("../node_modules/katex/dist/", import.meta.url);
export function asset(path: string) {
  if (Object.hasOwn(own, path))
    return {
      type: own[path] + "; charset=UTF-8",
      file: new URL("../web" + path, import.meta.url),
    };
  if (path === "/katex/katex.min.js")
    return {
      type: "text/javascript; charset=UTF-8",
      file: new URL("katex.min.js", katex),
    };
  if (path === "/katex/katex.min.css")
    return {
      type: "text/css; charset=UTF-8",
      file: new URL("katex.min.css", katex),
    };
  const font = path.match(/^\/katex\/(fonts\/KaTeX_[A-Za-z0-9-]+\.woff2)$/);
  if (font) return { type: "font/woff2", file: new URL(font[1], katex) };
}
