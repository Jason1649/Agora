import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { createHash, randomBytes } from "node:crypto";
import { asset } from "./assets.ts";
import { identify, handle, headers, type Account } from "./http.ts";
export function local(db: DatabaseSync, accounts: Account[]) {
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  return createServer(async (req, res) => {
    try {
      const host = "127.0.0.1:" + req.socket.localPort;
      if (req.headers.host !== host) {
        res.writeHead(403).end();
        return;
      }
      const path = new URL(req.url!, "http://" + host).pathname;
      const files: Record<string, string> = {
        "/": "text/html",
        "/room.js": "text/javascript",
        "/style.css": "text/css",
      };
      if (Object.hasOwn(files, path)) {
        const body = readFileSync(
          new URL(
            "../web" + (path === "/" ? "/index.html" : path),
            import.meta.url,
          ),
        );
        res
          .writeHead(200, {
            ...headers,
            "Content-Type": files[path] + "; charset=UTF-8",
          })
          .end(body);
        return;
      }
      const extra = asset(path);
      if (extra) {
        if (!existsSync(extra.file)) {
          res.writeHead(404, headers).end();
          return;
        }
        res
          .writeHead(200, { ...headers, "Content-Type": extra.type })
          .end(readFileSync(extra.file));
        return;
      }
      const r = new Request("http://" + host + req.url, {
        headers: req.headers,
        method: req.method,
        ...(req.method === "POST"
          ? { body: Readable.toWeb(req), duplex: "half" }
          : {}),
      } as RequestInit);
      const user = await identify(
        req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] || "",
        accounts,
      );
      const response = await handle(
        r,
        async (sql, ...a) => db.prepare(sql).all(...a),
        user,
        accounts.map((x) => x.name),
      );
      res
        .writeHead(response.status, Object.fromEntries(response.headers))
        .end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
}
export function account(name: string, token: string, operator = false) {
  return {
    name,
    operator,
    digest: createHash("sha256").update(token).digest("hex"),
  };
}
if (import.meta.main) {
  const accounts = ["editor", "north", "south"].map((name, i) => {
    const token = randomBytes(32).toString("hex");
    console.log(name, token);
    return account(name, token, i === 0);
  });
  const port = Number(process.env.PORT || 3456);
  local(new DatabaseSync(process.env.ROOM_FILE || ":memory:"), accounts).listen(
    port,
    "127.0.0.1",
    () => console.log("Local only. Open http://127.0.0.1:" + port),
  );
}
