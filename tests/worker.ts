// A local Workers runtime for the Cloudflare adapter: wrangler dev with local D1
// and key-value storage in a temporary directory. No account or network is used.
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "../src/cloudflare/build.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const run = promisify(execFile);

export const member = (name: string, operator = false) => {
  const key = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(key).digest("hex");
  return { key, account: { name, operator, digest } };
};
export type Member = ReturnType<typeof member>;

const freePort = () =>
  new Promise<number>((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as any;
      s.close(() => ok(port));
    });
  });

export async function worker(
  members: Member[],
  vars: Record<string, string> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "agora-worker-"));
  const assets = join(dir, "dist");
  build(assets);
  const port = await freePort();
  const origin = "http://127.0.0.1:" + port;
  const config = join(dir, "wrangler.json");
  const env = {
    ...process.env,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(dir, "logs"),
    CLOUDFLARE_API_TOKEN: "",
    CI: "true",
  };
  const configure = (people: Member[], extra = vars) => {
    writeFileSync(
      config,
      JSON.stringify({
        name: "agora-test",
        main: join(root, "src/cloudflare/worker.ts"),
        compatibility_date: "2026-12-01",
        compatibility_flags: ["global_fetch_strictly_public"],
        d1_databases: [{ binding: "DB", database_name: "t", database_id: "t" }],
        kv_namespaces: [{ binding: "OAUTH_KV", id: "t" }],
        assets: { directory: assets, binding: "ASSETS", html_handling: "none" },
        triggers: { crons: ["17 3 * * *"] },
        vars: {
          ORIGIN: origin,
          ACCOUNTS: JSON.stringify(people.map((p) => p.account)),
          ...extra,
        },
      }),
    );
  };
  configure(members);
  const state = join(dir, "state");
  await run(
    process.execPath,
    [
      wrangler,
      "d1",
      "execute",
      "DB",
      "--local",
      "--persist-to",
      state,
      "-c",
      config,
      "--file",
      join(root, "schema.sql"),
    ],
    { env, cwd: dir },
  );

  let child: ReturnType<typeof spawn>;
  let output = "";
  const start = async () => {
    child = spawn(
      process.execPath,
      [
        wrangler,
        "dev",
        "-c",
        config,
        "--ip",
        "127.0.0.1",
        "--port",
        String(port),
        "--persist-to",
        state,
        "--test-scheduled",
        "--inspector-port",
        "0",
        "--show-interactive-dev-session=false",
      ],
      { env, cwd: dir, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    await new Promise<void>((ok, fail) => {
      const timer = setTimeout(() => fail(Error("No start: " + output)), 60000);
      const read = (chunk: Buffer) => {
        output += chunk;
        if (output.slice(-2000).includes("Ready on")) {
          clearTimeout(timer);
          ok();
        }
      };
      child.stdout!.on("data", read);
      child.stderr!.on("data", read);
      child.on("exit", () => fail(Error("Exited: " + output)));
    });
  };
  const stop = async () => {
    if (child.exitCode !== null) return;
    const gone = new Promise((ok) => child.once("exit", ok));
    // The whole group, which this call started: wrangler runs workerd below it.
    process.kill(-child.pid!, "SIGTERM");
    await gone;
  };
  await start();
  return {
    origin,
    dir,
    state,
    output: () => output,
    async restart(people: Member[], extra = vars) {
      await stop();
      output = "";
      configure(people, extra);
      await start();
    },
    async close() {
      await stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
