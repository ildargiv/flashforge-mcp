import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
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
    for (const key of ["machine", "material", "filaments", "colors", "orient", "supports", "brim"]) {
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

function writeFixtureProfiles() {
  const dir = mkdtempSync(join(tmpdir(), "ffmcp-profiles-"));
  mkdirSync(join(dir, "machine"), { recursive: true });
  mkdirSync(join(dir, "process"), { recursive: true });
  writeFileSync(join(dir, "machine", "TestPrinter 0.4 nozzle.json"), JSON.stringify({
    name: "TestPrinter 0.4 nozzle",
    printer_model: "TestPrinter",
    printable_area: ["0x0", "40x40"],
    printable_height: "40",
    nozzle_diameter: ["0.4"],
    single_extruder_multi_material: "0",
    min_layer_height: "0.1",
    max_layer_height: "0.4",
  }));
  // Ancestor carries the compatibility list; the child only inherits it.
  writeFileSync(join(dir, "process", "fdm_parent.json"), JSON.stringify({
    compatible_printers: ["TestPrinter 0.4 nozzle"],
    layer_height: "0.2",
  }));
  writeFileSync(join(dir, "process", "child.json"), JSON.stringify({
    inherits: "fdm_parent",
    name: "child",
  }));
  return dir;
}

// ASCII STL: a small base with a wider overhanging slab, so auto-orientation
// picks a rotated pose and the support/brim code must use that pose.
function writeOverhangStl(path) {
  const t = [
    [[-4, -4, 0], [4, 4, 0], [4, -4, 0]],
    [[-4, -4, 0], [-4, 4, 0], [4, 4, 0]],
    [[-4, -4, 20], [4, -4, 20], [4, 4, 20]],
    [[-4, -4, 20], [4, 4, 20], [-4, 4, 20]],
    [[-4, -4, 0], [4, -4, 0], [4, -4, 20]],
    [[-4, -4, 0], [4, -4, 20], [-4, -4, 20]],
    [[4, -4, 0], [4, 4, 0], [4, 4, 20]],
    [[4, -4, 0], [4, 4, 20], [4, -4, 20]],
    [[4, 4, 0], [-4, 4, 0], [-4, 4, 20]],
    [[4, 4, 0], [-4, 4, 20], [4, 4, 20]],
    [[-4, 4, 0], [-4, -4, 0], [-4, -4, 20]],
    [[-4, 4, 0], [-4, -4, 20], [-4, 4, 20]],
    [[-20, -20, 20], [20, 20, 20], [20, -20, 20]],
    [[-20, -20, 20], [-20, 20, 20], [20, 20, 20]],
    [[-20, -20, 24], [20, -20, 24], [20, 20, 24]],
    [[-20, -20, 24], [20, 20, 24], [-20, 20, 24]],
    [[-20, -20, 20], [20, -20, 20], [20, -20, 24]],
    [[-20, -20, 20], [20, -20, 24], [-20, -20, 24]],
    [[20, -20, 20], [20, 20, 20], [20, 20, 24]],
    [[20, -20, 20], [20, 20, 24], [20, -20, 24]],
    [[20, 20, 20], [-20, 20, 20], [-20, 20, 24]],
    [[20, 20, 20], [-20, 20, 24], [20, 20, 24]],
    [[-20, 20, 20], [-20, -20, 20], [-20, -20, 24]],
    [[-20, 20, 20], [-20, -20, 24], [-20, 20, 24]],
  ];
  const lines = ["solid overhang"];
  for (const [a, b, c] of t) {
    lines.push("facet normal 0 0 0", "  outer loop");
    for (const v of [a, b, c]) lines.push(`    vertex ${v[0]} ${v[1]} ${v[2]}`);
    lines.push("  endloop", "endfacet");
  }
  lines.push("endsolid overhang");
  writeFileSync(path, lines.join("\n"));
}

test("numeric supports and auto-rotation use the chosen orientation", async () => {
  const fixtures = writeFixtureProfiles();
  const stl = join(fixtures, "overhang.stl");
  writeOverhangStl(stl);
  const { p, call } = startServer({
    FLASHSTUDIO_PROFILES: fixtures,
    FLASHFORGE_MCP_NO_MEMORY: "1",
  });
  try {
    await init(call);

    const numeric = await call("tools/call", {
      name: "flash_advise",
      arguments: { stl, machine: "TestPrinter", supports: 25 },
    });
    assert.ok(numeric.result?.content?.[0]?.text, "advise returned text");
    const nt = numeric.result.content[0].text;
    assert.match(nt, /Supports:\s+tree\/organic, 25°/);
    assert.match(nt, />25°/, "geometry analysis used the numeric support angle");

    const auto = await call("tools/call", {
      name: "flash_advise",
      arguments: { stl, machine: "TestPrinter", supports: "auto", orient: "auto" },
    });
    assert.ok(auto.result?.content?.[0]?.text, "auto-orientation advice returned text");
    const at = auto.result.content[0].text;
    assert.match(at, /Orientation:\s+.*X 180/);
    assert.match(at, /Supports:\s+none/);
  } finally {
    p.kill();
  }
});

test("process profiles are flattened before compatibility checks", async () => {
  const fixtures = writeFixtureProfiles();
  const { p, call } = startServer({
    FLASHSTUDIO_PROFILES: fixtures,
    FLASHFORGE_MCP_NO_MEMORY: "1",
  });
  try {
    await init(call);
    const r = await call("tools/call", {
      name: "flash_printer",
      arguments: { machine: "TestPrinter" },
    });
    const text = r.result.content[0].text;
    assert.match(text, /Processes \(1\)/);
    assert.match(text, /child/);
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

    const printer = await call("tools/call", { name: "flash_printer", arguments: {} });
    assert.match(printer.result.content[0].text, /Printers \(\d+\)/);

    const exported = await call("tools/call", {
      name: "flash_memory",
      arguments: { action: "export", file: join(home, "export.json") },
    });
    assert.match(exported.result.content[0].text, /Экспортировано/);
  } finally {
    p.kill();
  }
});
