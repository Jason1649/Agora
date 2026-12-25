// The fixed list of files the local host serves beyond the core reader.
const own: Record<string, string> = {
  "/extras.css": "text/css",
  "/files.js": "text/javascript",
};
export function asset(path: string) {
  if (Object.hasOwn(own, path))
    return {
      type: own[path] + "; charset=UTF-8",
      file: new URL("../web" + path, import.meta.url),
    };
}
