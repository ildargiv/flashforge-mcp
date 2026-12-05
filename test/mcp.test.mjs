import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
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
      "flash_memory", "flash_pack", "flash_printer", "flash_profiles", "flash_slice",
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


// A 100x100x50 machine keeps the bed arithmetic in the pack tests readable.
function writeBigMachine(dir) {
  writeFileSync(join(dir, "machine", "BigPrinter 0.4 nozzle.json"), JSON.stringify({
    name: "BigPrinter 0.4 nozzle",
    printer_model: "BigPrinter",
    printable_area: ["0x0", "100x100"],
    printable_height: "50",
    nozzle_diameter: ["0.4"],
    single_extruder_multi_material: "1",
    min_layer_height: "0.05",
    max_layer_height: "0.4",
  }));
}

function writeBoxStl(path, w, d, h) {
  const p = [
    [0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0],
    [0, 0, h], [w, 0, h], [w, d, h], [0, d, h],
  ];
  const f = [[0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 4, 5], [0, 5, 1],
             [1, 5, 6], [1, 6, 2], [2, 6, 7], [2, 7, 3], [3, 7, 4], [3, 4, 0]];
  const lines = ["solid box"];
  for (const [a, b, c] of f) {
    lines.push("facet normal 0 0 0", "  outer loop");
    for (const v of [p[a], p[b], p[c]]) lines.push(`    vertex ${v[0]} ${v[1]} ${v[2]}`);
    lines.push("  endloop", "endfacet");
  }
  lines.push("endsolid box");
  writeFileSync(path, lines.join("\n"));
}

// The shipped Flashforge HS PETG profile keeps the fan off for the first layer
// and ramps it up at the very end of it. That is correct slicing, so the audit
// must not report it as a first-layer adhesion problem.
function writeFanTailGcode(path) {
  const lines = [
    "; printer_model = TestPrinter",
    "; nozzle_diameter = 0.4",
    "; filament_settings_id = Flashforge HS PETG",
    "; filament_type = PETG",
    "; print_settings_id = 0.20mm Standard @FF TestPrinter",
    "; layer_height = 0.2",
    "; close_fan_the_first_x_layers = 1",
    "; total layer number = 2",
    "M140 S75",
    "M104 S235",
    ";Z:0.250",
    ";TYPE:External perimeter",
  ];
  for (let i = 1; i <= 30; i++) lines.push(`G1 X${(i % 30) + 1} Y${(i % 20) + 1} E${i}`);
  lines.push("M106 S200");
  lines.push("G1 X31 Y21 E31");
  lines.push(";Z:0.450");
  lines.push("G1 X31 Y22 E32");
  writeFileSync(path, lines.join("\n"));
}

test("fan that ramps up at the end of layer one is not a warning", async () => {
  const fixtures = writeFixtureProfiles();
  const gcode = join(fixtures, "fan_tail.gcode");
  writeFanTailGcode(gcode);
  const { p, call } = startServer({ FLASHSTUDIO_PROFILES: fixtures, FLASHFORGE_MCP_NO_MEMORY: "1" });
  try {
    await init(call);
    const r = await call("tools/call", { name: "flash_info", arguments: { file: gcode, check: true } });
    const t = r.result.content[0].text;
    assert.doesNotMatch(t, /обдув работает уже на первом слое/);
    assert.doesNotMatch(t, /хотя профиль держит его выключенным/);
    assert.match(t, /разгоняется в конце слоя 1/, "the tail ramp is reported as a note");
  } finally {
    p.kill();
  }
});

test("flash_pack plans a plate and writes a re-readable multi-object 3MF", async () => {
  const fixtures = writeFixtureProfiles();
  writeBigMachine(fixtures);
  const box = join(fixtures, "box.stl");
  writeBoxStl(box, 20, 20, 5);
  const { p, call } = startServer({ FLASHSTUDIO_PROFILES: fixtures, FLASHFORGE_MCP_NO_MEMORY: "1" });
  try {
    await init(call);
    const plate = join(fixtures, "plate.3mf");
    const r = await call("tools/call", {
      name: "flash_pack",
      arguments: { items: [{ mesh: box, count: 4 }], machine: "BigPrinter", brim: 5, gap: 5, margin: 3, out: plate },
    });
    const t = r.result.content[0].text;
    assert.match(t, /Items:\s+4 размещено/, "four copies placed");
    assert.match(t, /максимум 4 таких изделий/, "plate capacity reported");
    assert.match(t, /X\s+18\.0/, "coordinates start at the plate corner");
    assert.match(t, /X\s+53\.0/, "and repeat across the row");
    assert.ok(existsSync(plate), "multi-object 3MF written");

    // Reading the written file back proves the zip, the XML and every item
    // transform are valid: 4 copies x 12 triangles, spread over 55 x 55 mm.
    const back = await call("tools/call", { name: "flash_analyze", arguments: { stl: plate, machine: "BigPrinter" } });
    const bt = back.result.content[0].text;
    assert.match(bt, /Mesh:\s+48 треугольников/, "all four copies are in the 3MF");
    assert.match(bt, /Size:\s+55\.0 x 55\.0 x 5\.0 мм/, "placements land where the plan said");

    const over = await call("tools/call", {
      name: "flash_pack",
      arguments: { items: [{ mesh: box, count: 6 }], machine: "BigPrinter", brim: 5, gap: 5, margin: 3 },
    });
    const ot = over.result.content[0].text;
    assert.match(ot, /4 размещено, 2 не влезло/, "the overflow is reported, not hidden");
    assert.match(ot, /Не влезает: box/, "and named");
  } finally {
    p.kill();
  }
});

// A deliberately bad G-code: PETG with the fan on layer 1, supports switched on
// but never generated, two materials without a single tool change, ironing
// promised but missing, a brim that touches the plate edge, no parking at the
// end. The audit has to name every one of them.
function writeBadGcode(path) {
  const lines = [
    "; printer_model = TestPrinter",
    "; nozzle_diameter = 0.4",
    "; filament_settings_id = Flashforge PETG Pro;Flashforge PLA Basic",
    "; filament_type = PETG;PLA",
    "; print_settings_id = 0.12mm Standard @FF TestPrinter",
    "; layer_height = 0.12",
    "; initial_layer_print_height = 0.2",
    "; enable_support = 1",
    "; enable_prime_tower = 0",
    "; ironing_type = top",
    "; brim_type = outer_only",
    "; brim_width = 5",
    "; total layer number = 3",
    "M140 S85",
    "M104 S255",
    ";Z:0.200",
    "M106 S255",
    ";TYPE:Brim",
    "G1 X1 Y1 F1000 E1",
    "G1 X39 Y1 E2",
    "G1 X39 Y39 E3",
    ";TYPE:External perimeter",
    "G1 X10 Y10 E4",
    "G1 X20 Y20 E5",
  ];
  writeFileSync(path, lines.join("\n"));
}

test("flash_info check audits the G-code instead of trusting the header", async () => {
  const fixtures = writeFixtureProfiles();
  const gcode = join(fixtures, "bad.gcode");
  writeBadGcode(gcode);
  const { p, call } = startServer({ FLASHSTUDIO_PROFILES: fixtures, FLASHFORGE_MCP_NO_MEMORY: "1" });
  try {
    await init(call);
    const plain = await call("tools/call", { name: "flash_info", arguments: { file: gcode } });
    assert.doesNotMatch(plain.result.content[0].text, /Audit:/, "audit only runs with check:true");

    const r = await call("tools/call", { name: "flash_info", arguments: { file: gcode, check: true } });
    const t = r.result.content[0].text;
    assert.match(t, /Audit:/);
    assert.match(t, /обдув работает уже на первом слое/, "PETG + fan on layer one is caught");
    assert.match(t, /сегментов поддержки в файле нет/, "supports claimed but never generated");
    assert.match(t, /чистящая башня выключена/, "two materials without a prime tower");
    assert.match(t, /ни одной смены инструмента/, "two materials that never change tool");
    assert.match(t, /Утюжка заявлена/, "ironing promised but missing");
    assert.match(t, /отступ от края всего 1\.0 мм/, "the brim runs into the plate edge");
    assert.match(t, /не заканчивается парковкой/, "the file is cut off");
  } finally {
    p.kill();
  }
});
