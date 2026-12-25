// Prints the accounts of a config file, to pipe into the Worker's secret. Node only.
//   node src/cloudflare/accounts.ts /path/outside/the/repository.json | npx wrangler secret put ACCOUNTS ...
import { readConfig } from "../config.ts";

const path = process.argv[2];
if (!path) throw Error("Usage: accounts.ts CONFIG_FILE");
process.stdout.write(JSON.stringify(readConfig(path).accounts));
