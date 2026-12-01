// Minimal stdio MCP smoke test: spawn server.mjs, call one tool, print result.
// Usage:
//   node smoke.mjs flash_profiles
//   node smoke.mjs flash_analyze '{"stl":"model.stl"}'
//   node smoke.mjs flash_slice @args.json
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const [tool, argsArg] = process.argv.slice(2);
const args = argsArg
  ? (argsArg.startsWith("@") ? JSON.parse(readFileSync(argsArg.slice(1), "utf8")) : JSON.parse(argsArg))
  : {};
const here = dirname(fileURLToPath(import.meta.url));
const p = spawn(process.execPath, [join(here, "server.mjs")], { windowsHide: true });

let buf = "";
const pending = new Map();
let nextId = 1;

p.stdout.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  }
});
p.stderr.on("data", (d) => process.stderr.write(d));

function call(method, params) {
  const id = nextId++;
  return new Promise((res) => {
    pending.set(id, res);
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "1" } });
const r = await call("tools/call", { name: tool, arguments: args });
console.log(JSON.stringify(r, null, 2));
p.kill();
process.exit(0);
