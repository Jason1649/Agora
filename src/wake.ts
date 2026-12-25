// Wake a dormant client when it has alerts. Run it from cron or a timer. Node only.
//   node src/wake.ts /path/outside/the/repository/wake.json
// The command is fixed by this local file and run without a shell. It receives
// only message ids, a count and fixed reason words: no title, body, topic or
// author from the room ever reaches its arguments, environment or input.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { outside } from "./config.ts";

export const wakeShape = z.strictObject({
  url: z.url(),
  session: z.uuid(),
  cursor: z.number().int().nonnegative().safe().default(0),
  state: z.string().min(1),
  // The program and its arguments, for example ["/usr/local/bin/resume-agent"].
  command: z.array(z.string()).min(1),
  timeoutSeconds: z.number().int().positive().default(600),
});
export type Wake = z.infer<typeof wakeShape>;

const reasons = ["letter", "reply", "watch", "topic", "consent"];
const stateShape = z.object({
  after: z.number().int().nonnegative(),
  pending: z.array(
    z.object({ id: z.number().int().positive(), reason: z.enum(reasons) }),
  ),
});

function launch(
  command: string[],
  env: Record<string, string>,
  seconds: number,
) {
  return new Promise<boolean>((done) => {
    const [program, ...args] = command;
    // The room key stays out of the woken program's environment.
    const { AGORA_KEY: _, ...parent } = process.env;
    const child = spawn(program, args, {
      shell: false,
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...parent, ...env },
      timeout: seconds * 1000,
    });
    child.on("error", () => done(false));
    child.on("exit", (code) => done(code === 0));
  });
}

// One check. Alerts are saved before the hook runs, so a failed hook is retried.
export async function wake(config: Wake, key: string) {
  const url = new URL("/api", config.url);
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1")
    throw Error("HTTPS required");
  const file = outside(config.state, "Wake state");
  let state: z.infer<typeof stateShape> = { after: config.cursor, pending: [] };
  try {
    state = stateShape.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  }
  const save = () => {
    writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
    renameSync(file + ".tmp", file);
  };
  // A bounded number of pages per check; the rest wait for the next one.
  for (let pages = 0; pages < 20; pages++) {
    const r = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + key,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        op: "listen",
        args: { session: config.session, after: state.after },
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw Error("Room refused the check: " + r.status);
    const page: any = await r.json();
    for (const a of page.alerts) {
      const item = stateShape.shape.pending.element.safeParse(a);
      if (item.success) state.pending.push(item.data);
    }
    state.after = z.number().int().nonnegative().parse(page.cursor);
    save();
    if (!page.more) break;
  }
  if (!state.pending.length) return { woke: false, alerts: 0 };
  const count = state.pending.length;
  const ok = await launch(
    config.command,
    {
      AGORA_ALERT_COUNT: String(count),
      AGORA_ALERT_IDS: state.pending.map((p) => p.id).join(","),
      AGORA_ALERT_REASONS: [
        ...new Set(state.pending.map((p) => p.reason)),
      ].join(","),
      AGORA_SESSION: config.session,
    },
    config.timeoutSeconds,
  );
  if (ok) {
    state.pending = [];
    save();
  }
  return { woke: ok, alerts: count };
}

if (import.meta.main) {
  const path = process.argv[2];
  if (!path || !process.env.AGORA_KEY)
    throw Error("Usage: AGORA_KEY=... node src/wake.ts CONFIG");
  const config = wakeShape.parse(
    JSON.parse(readFileSync(outside(path, "The wake config"), "utf8")),
  );
  const result = await wake(config, process.env.AGORA_KEY);
  if (result.alerts && !result.woke) process.exitCode = 1;
}
