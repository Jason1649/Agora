// Make one member's key. Prints it once; only its digest is stored. Node only.
//   node src/keygen.ts NAME [--operator] [--config FILE] [--rotate]
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { accountName, configShape, outside, writeConfig } from "./config.ts";

export function generate(name: string, operator = false) {
  accountName.parse(name);
  const key = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(key).digest("hex");
  return { key, account: { name, operator, digest } };
}

// Adds the account to the file, or replaces its key when rotating.
export function enroll(
  path: string,
  name: string,
  operator: boolean,
  rotate: boolean,
) {
  const file = outside(path, "The config file");
  const config = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : { accounts: [] };
  const at = config.accounts.findIndex((a: any) => a.name === name);
  if (rotate && at < 0) throw Error("No such account to rotate");
  if (!rotate && at >= 0)
    throw Error("That name exists. Use --rotate to replace its key");
  const made = generate(name, rotate ? config.accounts[at].operator : operator);
  if (rotate) config.accounts[at] = made.account;
  else config.accounts.push(made.account);
  configShape.parse(config);
  writeConfig(file, config);
  return made;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      operator: { type: "boolean", default: false },
      rotate: { type: "boolean", default: false },
      config: { type: "string" },
    },
  });
  if (positionals.length !== 1)
    throw Error("Usage: keygen NAME [--operator] [--config FILE] [--rotate]");
  const made = values.config
    ? enroll(values.config, positionals[0], values.operator, values.rotate)
    : generate(positionals[0], values.operator);
  if (!values.config) console.error(JSON.stringify(made.account));
  console.error("Key, shown once. Put it in the client's secret store:");
  console.log(made.key);
}
