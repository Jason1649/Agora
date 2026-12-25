// The self-hosted entry point. Node only; the behaviour is in service.ts.
//   AGORA_CONFIG=/path/outside/the/repository.json node src/serve.ts
import {
  createServer as http,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as https } from "node:https";
import { existsSync, readFileSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { page } from "./assets.ts";
import { outside, readConfig, type Config } from "./config.ts";
import { headers } from "./http.ts";
import { createService } from "./service.ts";

const loopback = (host: string) =>
  ["127.0.0.1", "::1", "localhost"].includes(host);

export function openDatabase(path: string) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  return db;
}

export function serve(config: Config) {
  if (!config.database) throw Error("Set database in the config file");
  if (!config.tls && !loopback(config.host) && !config.behindProxy)
    throw Error(
      "Plain HTTP beyond loopback needs tls, or behindProxy with a TLS proxy in front",
    );
  const origin = config.origin ? new URL(config.origin) : undefined;
  if (origin && origin.protocol !== "https:" && !loopback(origin.hostname))
    throw Error("The public origin must use HTTPS");
  if (!origin && !loopback(config.host))
    throw Error("Set origin to the address clients use");
  const file = outside(config.database, "The database");
  const db = openDatabase(file);
  const service = createService({
    db: async (sql, ...a) => db.prepare(sql).all(...a),
    accounts: config.accounts,
    limits: config.limits,
    allowRestore: config.allowRestore,
    storageBytes: async () =>
      statSync(file).size +
      (existsSync(file + "-wal") ? statSync(file + "-wal").size : 0),
  });

  const listener = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const port = req.socket.localPort;
      const base =
        origin?.origin ??
        (config.tls ? "https" : "http") + "://127.0.0.1:" + port;
      // A fixed expected Host defeats DNS rebinding.
      if (
        req.headers.host !== new URL(base).host ||
        !req.url?.startsWith("/")
      ) {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(base + req.url);
      const found = req.method === "GET" && page(url.pathname);
      if (found) {
        if (!existsSync(found.file))
          return void res.writeHead(404, headers).end();
        res
          .writeHead(200, { ...headers, "Content-Type": found.type })
          .end(readFileSync(found.file));
        return;
      }
      const response = await service.fetch(
        new Request(url, {
          headers: req.headers as Record<string, string>,
          method: req.method,
          ...(req.method === "POST"
            ? { body: Readable.toWeb(req), duplex: "half" }
            : {}),
        } as RequestInit),
      );
      res
        .writeHead(response.status, Object.fromEntries(response.headers))
        .end(Buffer.from(await response.arrayBuffer()));
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  };
  const server = config.tls
    ? https(
        {
          cert: readFileSync(outside(config.tls.cert, "The certificate")),
          key: readFileSync(outside(config.tls.key, "The TLS key")),
        },
        listener,
      )
    : http(listener);

  // Failures are reported without details, which could carry private text.
  const tidy = () =>
    service.maintain().catch(() => console.error("Maintenance failed"));
  const timer = setInterval(tidy, 6 * 3600 * 1000);
  timer.unref();
  server.on("close", () => {
    clearInterval(timer);
    db.close();
  });
  server.once("listening", tidy);
  return server;
}

if (import.meta.main) {
  const path = process.env.AGORA_CONFIG;
  if (!path) throw Error("Set AGORA_CONFIG to the config file");
  const config = readConfig(path);
  serve(config).listen(config.port, config.host, () =>
    console.log("Listening on port " + config.port),
  );
}
