import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, "..", "server.mjs");

function startServer(extraEnv = {}) {
  const p = spawn(process.execPath, [server], {
    windowsHide: true,
    env: { ...process.env, FLASHSTUDIO_BIN: "/nonexistent/flash studio", ...extraEnv },
  });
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
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  p.stderr.resume();
  const call = (method, params = {}) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, res);
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    setTimeout(() => rej(new Error(`timeout waiting for ${method}`)), 5000);
  });
  return { p, call };
}

const init = (call) => call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });

test("MCP handshake and tool list", async () => {
  const { p, call } = startServer();
  try {
    const handshake = await init(call);
    assert.equal(handshake.jsonrpc, "2.0");
    assert.ok(handshake.result.capabilities.tools, "server advertises tools capability");

    const list = await call("tools/list");
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "flash_advise", "flash_analyze", "flash_info",
      "flash_memory", "flash_printer", "flash_profiles", "flash_slice",
    ]);

    const slice = list.result.tools.find((t) => t.name === "flash_slice");
    for (const key of ["machine", "material", "orient", "supports", "brim"]) {
      assert.ok(slice.inputSchema.properties[key], `flash_slice accepts ${key}`);
    }
    const memory = list.result.tools.find((t) => t.name === "flash_memory");
    assert.ok(memory.inputSchema.properties.action, "flash_memory is action-based");
  } finally {
    p.kill();
  }
});

test("unknown tool returns an MCP error, not a crash", async () => {
  const { p, call } = startServer();
  try {
    await init(call);
    const r = await call("tools/call", { name: "nope", arguments: {} });
    assert.ok(r.error, "error is returned");
  } finally {
    p.kill();
  }
});

test("memory learns preferences and feedback", async () => {
  const home = mkdtempSync(join(tmpdir(), "ffmcp-test-"));
  const { p, call } = startServer({ FLASHFORGE_MCP_HOME: home });
  try {
    await init(call);

    const set = await call("tools/call", {
      name: "flash_memory",
      arguments: { action: "set", values: { defaultMaterial: "petg", quality: "standard" } },
    });
    assert.match(set.result.content[0].text, /defaultMaterial=petg/);

    const learned = await call("tools/call", {
      name: "flash_memory",
      arguments: { action: "learn", machine: "AD5X", notes: ["dry PETG before printing"] },
    });
    assert.match(learned.result.content[0].text, /dry PETG before printing/);

    const status = await call("tools/call", { name: "flash_memory", arguments: { action: "status" } });
    assert.match(status.result.content[0].text, /defaultMaterial=petg/);
    assert.match(status.result.content[0].text, /Printers \(1\)/);

    const printer = await call("tools/call", { name: "flash_printer", arguments: { machine: "AD5X" } });
    assert.match(printer.result.content[0].text, /220 x 220 x 220/);
    assert.match(printer.result.content[0].text, /dry PETG before printing/);

    const exported = await call("tools/call", {
      name: "flash_memory",
      arguments: { action: "export", file: join(home, "export.json") },
    });
    assert.match(exported.result.content[0].text, /Экспортировано/);
  } finally {
    p.kill();
  }
});
