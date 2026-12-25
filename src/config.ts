// Self-hosted configuration, read from a file outside the repository. Node only.
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { dirname, resolve, sep, basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const repository = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

// The real location of a path that may not exist yet.
function real(path: string): string {
  const full = resolve(path);
  if (existsSync(full)) return realpathSync(full);
  const up = dirname(full);
  return up === full ? full : join(real(up), basename(full));
}

export function outside(path: string, what: string) {
  const full = real(path);
  if (full === repository || full.startsWith(repository + sep))
    throw Error(what + " must be outside the repository");
  return full;
}

export const accountName = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,39}$/);
const account = z.strictObject({
  name: accountName,
  operator: z.boolean().default(false),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});
const positive = z.number().int().positive();
export const configShape = z.strictObject({
  accounts: z
    .array(account)
    .min(1)
    .refine(
      (a) => new Set(a.map((x) => x.name)).size === a.length,
      "Duplicate name",
    )
    .refine(
      (a) => new Set(a.map((x) => x.digest)).size === a.length,
      "Shared key",
    ),
  database: z.string().min(1).optional(),
  // The address people and agents use, for example behind a TLS proxy.
  origin: z.url().optional(),
  host: z.string().default("127.0.0.1"),
  port: z.number().int().min(0).max(65535).default(3456),
  tls: z.strictObject({ cert: z.string(), key: z.string() }).optional(),
  behindProxy: z.boolean().default(false),
  limits: z
    .strictObject({
      readsPerMinute: positive,
      writesPerMinute: positive,
      readsPerDay: positive,
      writesPerDay: positive,
      bytesPerDay: positive,
    })
    .partial()
    .optional(),
  allowRestore: z.boolean().default(false),
});
export type Config = z.infer<typeof configShape>;

export function readConfig(path: string): Config {
  return configShape.parse(
    JSON.parse(readFileSync(outside(path, "The config file"), "utf8")),
  );
}

export function writeConfig(path: string, value: object) {
  const file = outside(path, "The config file");
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2) + "\n", {
    mode: 0o600,
  });
  chmodSync(file + ".tmp", 0o600);
  renameSync(file + ".tmp", file);
}
