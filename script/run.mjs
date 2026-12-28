#!/usr/bin/env node
/**
 * Process launcher with sane server defaults.
 *
 * Node's libuv threadpool defaults to 4 threads and every `dns.lookup()`
 * (getaddrinfo) runs on it. The investor crawler fetches 60–80 pages in
 * parallel, so with the default pool most live sites time out waiting for a
 * DNS slot. `UV_THREADPOOL_SIZE` is only read when the process starts, so it
 * has to be set here, before Node boots the real entry point.
 *
 * Usage: node script/run.mjs [--env KEY=VALUE ...] <entry> [...args]
 */
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const env = { ...process.env };
while (args[0] === "--env") {
  const pair = args[1] ?? "";
  const eq = pair.indexOf("=");
  if (eq > 0) env[pair.slice(0, eq)] = pair.slice(eq + 1);
  args.splice(0, 2);
}
const [entry, ...rest] = args;
if (!entry) {
  console.error("Usage: node script/run.mjs [--env KEY=VALUE ...] <entry> [...args]");
  process.exit(1);
}
if (!env.UV_THREADPOOL_SIZE) env.UV_THREADPOOL_SIZE = "64";

const child = spawn(process.execPath, [entry, ...rest], {
  stdio: "inherit",
  env,
});
child.on("error", (err) => {
  console.error(`[run] Failed to start ${entry}: ${err.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig);
  });
}
