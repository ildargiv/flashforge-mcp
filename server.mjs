#!/usr/bin/env node
// Flash Studio MCP server — wraps the Flash Studio (Orca-Flashforge) CLI.
// Zero dependencies, stdio JSON-RPC 2.0.
//
// Tools:
//   flash_profiles  - list machines/filaments/processes bundled with the install
//   flash_analyze   - geometry report: bbox, volume, bed contact, overhangs, orientations
//   flash_slice     - slice an STL/3MF with Flash Studio's CLI (flattened profiles,
//                     infill/supports/fuzzy-skin overrides, returns print summary)
//   flash_info      - parse an existing .gcode for estimate/layers/temps/filament
//                     (check:true adds an independent audit of the file)
//   flash_pack      - fit several meshes on one bed: layout, coordinates,
//                     optional multi-object 3MF
//
// Config via env:
//   FLASHSTUDIO_BIN      - path to flash studio.exe (default: standard install dir)
//   FLASHSTUDIO_PROFILES - path to the bundled Flashforge profiles folder

import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, renameSync, statSync, copyFileSync, unlinkSync } from "node:fs";
import { inflateRawSync, deflateRawSync } from "node:zlib";
import { tmpdir, homedir } from "node:os";
import { join, resolve, basename, extname, dirname, isAbsolute } from "node:path";

// Locate the slicer instead of hardcoding one machine's install path.
const SLICER_CANDIDATES = [
  process.env.FLASHSTUDIO_BIN,
  "C:\\Program Files\\Flashforge\\Flash Studio Desktop\\flash studio.exe",
  "C:\\Program Files (x86)\\Flashforge\\Flash Studio Desktop\\flash studio.exe",
  "/Applications/Flash Studio.app/Contents/MacOS/flash studio",
  "/Applications/FlashStudio.app/Contents/MacOS/flash studio",
].filter(Boolean);
const SLICER = SLICER_CANDIDATES.find((p) => existsSync(p)) || SLICER_CANDIDATES[0];

function profilesDir() {
  if (process.env.FLASHSTUDIO_PROFILES) return process.env.FLASHSTUDIO_PROFILES;
  const roots = [
    join(dirname(SLICER), "resources", "profiles", "Flashforge"),
    join(dirname(SLICER), "..", "Resources", "profiles", "Flashforge"),
  ];
  return roots.find((p) => existsSync(p)) || roots[0];
}
const PROFILES = profilesDir();
const MESHES = [".stl", ".3mf", ".obj", ".off", ".amf"];

// Material presets tuned for the AD5X + ordinary (non-Flashforge) filament.
// The profile supplies speeds/fan/cooling; these numbers only correct the
// temperature and the support/interface gaps that decide whether supports
// fuse to the part.
const MATERIALS = {
  pla:  { label: "PLA",  filament: "Flashforge PLA Basic", nozzle: 215, bed: 60,  density: 1.24, supportGap: 0.18, plate: "High Temp Plate" },
  petg: { label: "PETG", filament: "Flashforge HS PETG",   nozzle: 250, bed: 80,  density: 1.27, supportGap: 0.26, plate: "High Temp Plate" },
  abs:  { label: "ABS",  filament: "Flashforge ABS Basic", nozzle: 260, bed: 100, density: 1.04, supportGap: 0.20, plate: "High Temp Plate" },
  asa:  { label: "ASA",  filament: "Flashforge ASA Basic", nozzle: 260, bed: 100, density: 1.05, supportGap: 0.20, plate: "High Temp Plate" },
  tpu:  { label: "TPU",  filament: "Flashforge TPU 95A",   nozzle: 225, bed: 45,  density: 1.20, supportGap: 0.22, plate: "High Temp Plate" },
};

const log = (...a) => process.stderr.write("[flash-studio-mcp] " + a.join(" ") + "\n");

// ------------------------------------------------------------------ helpers

function run(bin, args, { timeoutMs = 600000 } = {}) {
  return new Promise((res) => {
    let p;
    try {
      p = spawn(bin, args, { windowsHide: true, env: process.env });
    } catch (e) {
      return res({ code: -1, out: "", err: String(e) });
    }
    let out = "", err = "";
    const timer = setTimeout(() => { try { p.kill(); } catch {} res({ code: -1, out, err: err + "\n[timed out]" }); }, timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", (e) => { clearTimeout(timer); res({ code: -1, out, err: String(e) }); });
    p.on("close", (code) => { clearTimeout(timer); res({ code, out, err }); });
  });
}

function jsonRead(p) {
  try { return JSON.parse(readFileSync(p, "utf8")); }
  catch (e) { throw new Error(`Cannot parse ${p}: ${e.message}`); }
}

function listJson(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".json"));
}

// Find an ancestor profile by base name. Vendor folders keep their own copies
// of "Generic PLA @System" etc., and the shared OrcaFilamentLibrary holds the
// rest, so the same directory is tried first, then every other profile folder
// with the same role (machine / process / filament / printer).
let PROFILE_INDEX = null;
function profileIndex() {
  if (PROFILE_INDEX) return PROFILE_INDEX;
  const index = new Map();
  // PROFILES normally points at one vendor folder; step up when it already
  // contains role subfolders, otherwise treat it as the install root.
  const isVendor = ["machine", "process", "filament"].some((r) => existsSync(join(PROFILES, r)));
  const root = isVendor ? dirname(PROFILES) : PROFILES;
  let vendors = [];
  try {
    vendors = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => join(root, e.name));
  } catch { vendors = [PROFILES]; }
  if (isVendor) vendors.unshift(PROFILES);
  for (const vendor of vendors) {
    for (const role of ["machine", "process", "filament", "printer"]) {
      const dir = join(vendor, role);
      if (!existsSync(dir)) continue;
      for (const f of listJson(dir)) {
        const key = `${role}/${f.toLowerCase()}`;
        // First hit wins, and own vendor folders are scanned before others.
        if (!index.has(key)) index.set(key, join(dir, f));
      }
    }
  }
  PROFILE_INDEX = index;
  return index;
}

function findAncestor(currentPath, baseName) {
  const own = join(dirname(currentPath), `${baseName}.json`);
  if (existsSync(own)) return own;
  const role = basename(dirname(currentPath)).toLowerCase();
  return profileIndex().get(`${role}/${baseName.toLowerCase()}.json`) || null;
}

// Merge a profile file with its "inherits" ancestors (nearest last wins).
// The CLI does NOT resolve "inherits" for process/filament files, so the
// chain must be flattened or speeds/accelerations/temps silently fall back
// to Orca's generic defaults (60 mm/s walls, 120 mm/s travel, ...).
function flattenProfile(path) {
  const chain = [];
  let p = path;
  for (let seen = 0; p && existsSync(p) && seen < 20; seen++) {
    const j = jsonRead(p);
    chain.unshift(j);
    p = j.inherits ? findAncestor(p, j.inherits) : null;
  }
  if (p) {
    throw new Error(`Profile ${path} cannot be flattened: missing ancestor "${basename(p)}"`);
  }
  const out = Object.assign({}, ...chain);
  return out;
}

function fuzzyMatch(files, needle) {
  const n = String(needle).toLowerCase();
  const exact = files.find((f) => f.toLowerCase() === n || f.toLowerCase() === (n + ".json"));
  if (exact) return exact;
  const includes = files.filter((f) => f.toLowerCase().includes(n));
  return includes[0] || null;
}

// -------------------------------------------------------------- machine info

function nozzleOf(machine) {
  const nd = machine?.nozzle_diameter;
  const v = Array.isArray(nd) ? nd[0] : nd;
  return v ? String(v) : "0.4";
}

function isAD5X(machine) {
  return /AD5X/i.test(String(machine?.printer_model || machine?.name || ""));
}

function machineLimits(machine) {
  const xs = [], ys = [];
  for (const p of machine?.printable_area || []) {
    const [x, y] = String(p).split("x").map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) { xs.push(x); ys.push(y); }
  }
  if (!xs.length) return { w: 220, d: 220, h: Number(machine?.printable_height) || 220 };
  return {
    w: xs.length ? Math.max(...xs) - Math.min(...xs) : 220,
    d: ys.length ? Math.max(...ys) - Math.min(...ys) : 220,
    h: Number(machine?.printable_height) || 220,
  };
}

// Bounding box of an STL (binary or ASCII) or OBJ. 3MF is a zip: not parsed.
function meshBounds(path) {
  const ext = extname(path).toLowerCase();
  const buf = readFileSync(path);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const add = (x, y, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < lo[0]) lo[0] = x; if (y < lo[1]) lo[1] = y; if (z < lo[2]) lo[2] = z;
    if (x > hi[0]) hi[0] = x; if (y > hi[1]) hi[1] = y; if (z > hi[2]) hi[2] = z;
  };

  if (ext === ".stl") {
    const tris = buf.length >= 84 ? buf.readUInt32LE(80) : 0;
    if (tris > 0 && buf.length >= 84 + tris * 50) {
      for (let i = 0; i < tris; i++) {
        const off = 84 + i * 50 + 12;
        for (let v = 0; v < 3; v++) {
          add(buf.readFloatLE(off + v * 12), buf.readFloatLE(off + v * 12 + 4), buf.readFloatLE(off + v * 12 + 8));
        }
      }
    } else {
      const txt = buf.toString("utf8");
      const re = /vertex\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)/g;
      let m;
      while ((m = re.exec(txt))) add(+m[1], +m[2], +m[3]);
    }
  } else if (ext === ".obj") {
    const txt = buf.toString("utf8");
    const re = /^v\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)/gm;
    let m;
    while ((m = re.exec(txt))) add(+m[1], +m[2], +m[3]);
  } else if (ext === ".3mf") {
    return bounds3mf(path);
  } else {
    return null;
  }
  if (!Number.isFinite(hi[0])) return null;
  return { min: lo, max: hi, size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] };
}

function checkFit(machine, bounds) {
  if (!bounds) return null;
  const lim = machineLimits(machine);
  const [x, y, z] = bounds.size;
  const over = [];
  if (x > lim.w + 0.01) over.push(`X ${x.toFixed(1)} > ${lim.w}`);
  if (y > lim.d + 0.01) over.push(`Y ${y.toFixed(1)} > ${lim.d}`);
  if (z > lim.h + 0.01) over.push(`Z ${z.toFixed(1)} > ${lim.h}`);
  const fitsRotated = x <= lim.d + 0.01 && y <= lim.w + 0.01 && z <= lim.h + 0.01;
  return { ...lim, size: bounds.size, over, fitsRotated };
}

// ------------------------------------------------------------ 3MF support

// Minimal ZIP reader (central directory only). Returns the decompressed
// bytes of the first entry whose name matches, or null.
function zipRead(buf, nameRe) {
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocd = buf.lastIndexOf(sig);
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  let p = cdOff;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    if (nameRe.test(name)) {
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.slice(start, start + compSize);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

// Every ZIP entry whose name matches, decompressed.
function zipAll(buf, nameRe) {
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocd = buf.lastIndexOf(sig);
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  const cdOff = buf.readUInt32LE(eocd + 16);
  let p = cdOff;
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    if (nameRe.test(name)) {
      try {
        const lNameLen = buf.readUInt16LE(localOff + 26);
        const lExtraLen = buf.readUInt16LE(localOff + 28);
        const start = localOff + 30 + lNameLen + lExtraLen;
        const data = buf.slice(start, start + compSize);
        out.push({ name, data: method === 0 ? data : method === 8 ? inflateRawSync(data) : null });
      } catch {}
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out.filter((x) => x.data);
}

// 3MF transform: 12 floats in the spec's row-major 3x4 order.
function parseTransform(s) {
  if (!s) return null;
  const n = String(s).trim().split(/\s+/).map(Number);
  return n.length === 12 && n.every(Number.isFinite) ? n : null;
}

function applyTransform(p, m) {
  if (!m) return p;
  const [x, y, z] = p;
  // Layout the slicer ecosystem actually writes: the 3x3 in column-major order
  // (indices 0-8) and the translation in the last three numbers. The 3MF spec
  // wording puts translation at m03/m13/m23, but Bambu Studio, OrcaSlicer and
  // Flash Studio all write "...tx ty tz" — reading the spec order silently
  // teleports every Bambu project to the bed corner.
  return [
    x * m[0] + y * m[3] + z * m[6] + m[9],
    x * m[1] + y * m[4] + z * m[7] + m[10],
    x * m[2] + y * m[5] + z * m[8] + m[11],
  ];
}

// Parse every model part of a 3MF. Bambu/Orca projects keep the mesh in
// "3D/Objects/object_N.model" and reference it from "3D/3dmodel.model" via
// <component p:path="...">, so following those links is required.
function load3mf(path) {
  const buf = readFileSync(path);
  const parts = zipAll(buf, /(^|\/)(3dmodel\.model|objects\/[^/]+\.model)$/i);
  if (!parts.length) return null;
  const attr = (s, name) => {
    const m = String(s).match(new RegExp(`\\b${name}="([^"]+)"`));
    return m ? m[1] : null;
  };
  const norm = (p) => String(p).replace(/^\/+/, "").toLowerCase();
  const objects = new Map();
  let rootXml = null;
  for (const { name, data } of parts) {
    if (data.length > 200 * 1024 * 1024) continue;
    const xml = data.toString("utf8");
    const part = norm(name);
    if (/3dmodel\.model$/.test(part) && rootXml === null) rootXml = xml;
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
    let m;
    while ((m = objRe.exec(xml))) {
      const id = attr(m[1], "id");
      if (!id) continue;
      const body = m[2];
      const verts = [];
      const vRe = /<vertex\b([^>]*?)\/?>/g;
      let v;
      while ((v = vRe.exec(body))) {
        const p = [+attr(v[1], "x"), +attr(v[1], "y"), +attr(v[1], "z")];
        verts.push(p.every(Number.isFinite) ? p : null);
      }
      const tris = [];
      const tRe = /<triangle\b([^>]*?)\/?>/g;
      let t;
      while ((t = tRe.exec(body))) {
        const a = Number(attr(t[1], "v1")), b = Number(attr(t[1], "v2")), c = Number(attr(t[1], "v3"));
        if ([a, b, c].every(Number.isInteger)) tris.push([a, b, c]);
      }
      const comps = [];
      const cRe = /<component\b([^>]*?)\/?>/g;
      let c;
      while ((c = cRe.exec(body))) {
        const oid = attr(c[1], "objectid");
        if (!oid) continue;
        const cp = attr(c[1], "path");
        comps.push({
          part: cp ? norm(cp) : part,
          id: oid,
          m: parseTransform(attr(c[1], "transform")),
        });
      }
      objects.set(`${part}#${id}`, { verts, tris, comps });
    }
  }
  if (rootXml === null) return null;
  const buildM = rootXml.match(/<build\b[^>]*>([\s\S]*?)<\/build>/);
  if (!buildM) return null;
  const rootPart = [...new Set([...objects.keys()].map((k) => k.split("#")[0]))]
    .find((n) => /3dmodel\.model$/.test(n)) || "";
  const items = [];
  const iRe = /<item\b([^>]*?)\/?>/g;
  let it;
  while ((it = iRe.exec(buildM[1]))) {
    const id = attr(it[1], "objectid");
    if (!id) continue;
    const ip = attr(it[1], "path");
    items.push({
      part: ip ? norm(ip) : rootPart,
      id,
      m: parseTransform(attr(it[1], "transform")),
    });
  }
  return items.length ? { objects, items } : null;
}

function bounds3mf(path) {
  try {
    const m = load3mf(path);
    if (!m) return null;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const add = (p) => {
      for (let i = 0; i < 3; i++) {
        if (p[i] < lo[i]) lo[i] = p[i];
        if (p[i] > hi[i]) hi[i] = p[i];
      }
    };
    const walk = (part, id, chain, depth) => {
      if (depth > 20) return;
      const o = m.objects.get(`${part}#${id}`);
      if (!o) return;
      for (const v of o.verts) {
        if (!v) continue;
        let p = v;
        for (const mm of chain) p = applyTransform(p, mm);
        add(p);
      }
      for (const c of o.comps) walk(c.part, c.id, [c.m, ...chain], depth + 1);
    };
    for (const item of m.items) walk(item.part, item.id, [item.m], 0);
    if (!Number.isFinite(hi[0])) return null;
    return { min: lo, max: hi, size: [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]] };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------- mesh analysis

// All 3MF triangles in world coordinates as a flat [x,y,z,...] array.
// Cached for the last file because analyzeMesh makes two passes over it.
let TRI3MF = { path: null, data: null };
function triangles3mf(path) {
  if (TRI3MF.path === path) return TRI3MF.data;
  let data = null;
  try {
    const m = load3mf(path);
    if (m) {
      const out = [];
      const walk = (part, id, chain, depth) => {
        if (depth > 20) return;
        const o = m.objects.get(`${part}#${id}`);
        if (!o) return;
        for (const [a, b, c] of o.tris) {
          const va = o.verts[a], vb = o.verts[b], vc = o.verts[c];
          if (!va || !vb || !vc) continue;
          for (const v of [va, vb, vc]) {
            let q = v;
            for (const mm of chain) q = applyTransform(q, mm);
            out.push(q[0], q[1], q[2]);
          }
        }
        for (const c of o.comps) walk(c.part, c.id, [c.m, ...chain], depth + 1);
      };
      for (const item of m.items) walk(item.part, item.id, [item.m], 0);
      if (out.length) data = out;
    }
  } catch {
    data = null;
  }
  TRI3MF = { path, data };
  return data;
}

// Binary STL from a flat triangle array [x,y,z,...] (used when the CLI
// rejects a newer 3MF container but the mesh itself is valid).
function writeStl(flat, dest) {
  const n = Math.floor(flat.length / 9);
  const buf = Buffer.alloc(84 + n * 50);
  buf.writeUInt32LE(n, 80);
  for (let i = 0; i < n; i++) {
    const o = 84 + i * 50;
    const a = [flat[i * 9], flat[i * 9 + 1], flat[i * 9 + 2]];
    const b = [flat[i * 9 + 3], flat[i * 9 + 4], flat[i * 9 + 5]];
    const c = [flat[i * 9 + 6], flat[i * 9 + 7], flat[i * 9 + 8]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let nx = u[1] * v[2] - u[2] * v[1];
    let ny = u[2] * v[0] - u[0] * v[2];
    let nz = u[0] * v[1] - u[1] * v[0];
    const L = Math.hypot(nx, ny, nz) || 1;
    buf.writeFloatLE(nx / L, o);
    buf.writeFloatLE(ny / L, o + 4);
    buf.writeFloatLE(nz / L, o + 8);
    [a, b, c].forEach((p, j) => {
      buf.writeFloatLE(p[0], o + 12 + j * 12);
      buf.writeFloatLE(p[1], o + 16 + j * 12);
      buf.writeFloatLE(p[2], o + 20 + j * 12);
    });
  }
  writeFileSync(dest, buf);
  return n;
}

const ORIENT = [
  { mode: 0, label: "as-is" },
  { mode: 1, label: "X +90°" },
  { mode: 2, label: "X 180°" },
  { mode: 3, label: "X -90°" },
  { mode: 4, label: "Y +90°" },
  { mode: 5, label: "Y -90°" },
];

function rotPoint(p, mode) {
  const [x, y, z] = p;
  switch (mode) {
    case 1: return [x, -z, y];   // rotate +90 about X
    case 2: return [x, -y, -z];  // rotate 180 about X
    case 3: return [x, z, -y];   // rotate -90 about X
    case 4: return [z, y, -x];   // rotate +90 about Y
    case 5: return [-z, y, x];   // rotate -90 about Y
    default: return [x, y, z];
  }
}

// Walk every triangle of an STL/OBJ/3MF without keeping large meshes around.
function iterTriangles(path, cb) {
  const ext = extname(path).toLowerCase();
  if (ext === ".3mf") {
    const tris = triangles3mf(path);
    if (!tris) return 0;
    for (let i = 0; i + 8 < tris.length; i += 9) {
      cb([tris[i], tris[i + 1], tris[i + 2]],
        [tris[i + 3], tris[i + 4], tris[i + 5]],
        [tris[i + 6], tris[i + 7], tris[i + 8]]);
    }
    return tris.length / 9;
  }
  const buf = readFileSync(path);
  if (ext === ".stl") {
    const tris = buf.length >= 84 ? buf.readUInt32LE(80) : 0;
    if (tris > 0 && buf.length >= 84 + tris * 50) {
      for (let i = 0; i < tris; i++) {
        const o = 84 + i * 50 + 12;
        cb(
          [buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8)],
          [buf.readFloatLE(o + 12), buf.readFloatLE(o + 16), buf.readFloatLE(o + 20)],
          [buf.readFloatLE(o + 24), buf.readFloatLE(o + 28), buf.readFloatLE(o + 32)],
        );
      }
      return tris;
    }
    const txt = buf.toString("utf8");
    const verts = [...txt.matchAll(/vertex\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)\s+(-?[\d.eE+]+)/g)]
      .map((m) => [+m[1], +m[2], +m[3]]);
    for (let i = 0; i + 2 < verts.length; i += 3) cb(verts[i], verts[i + 1], verts[i + 2]);
    return Math.floor(verts.length / 3);
  }
  if (ext === ".obj") {
    const txt = buf.toString("utf8");
    const vs = [];
    let n = 0;
    for (const line of txt.split("\n")) {
      if (line.startsWith("v ")) {
        const m = line.trim().split(/\s+/);
        vs.push([+m[1], +m[2], +m[3]]);
      } else if (line.startsWith("f ")) {
        const idx = line.trim().split(/\s+/).slice(1).map((t) => {
          const i = parseInt(t.split("/")[0], 10);
          return i < 0 ? vs.length + i : i - 1;
        });
        for (let i = 1; i + 1 < idx.length; i++) {
          const a = vs[idx[0]], b = vs[idx[i]], c = vs[idx[i + 1]];
          if (a && b && c) { cb(a, b, c); n++; }
        }
      }
    }
    return n;
  }
  return 0;
}

// Geometry report: bbox, volume, bed contact and overhang area for the
// model as-is plus five axis-aligned re-orientations.
function analyzeMesh(path, angle = 30) {
  if (![".stl", ".obj", ".3mf"].includes(extname(path).toLowerCase())) return null;
  const sinA = Math.sin((Math.max(1, Math.min(89, angle)) * Math.PI) / 180);
  const st = ORIENT.map((o) => ({
    ...o, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity],
    contact: 0, overhang: 0, contactBox: null,
  }));
  let area = 0, volume = 0, tris = 0;
  let ok = true;

  const pass1 = (a, b, c) => {
    tris++;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += Math.hypot(nx, ny, nz) / 2;
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    for (const s of st) {
      for (const p of [a, b, c]) {
        const q = rotPoint(p, s.mode);
        for (let i = 0; i < 3; i++) {
          if (q[i] < s.min[i]) s.min[i] = q[i];
          if (q[i] > s.max[i]) s.max[i] = q[i];
        }
      }
    }
  };

  try {
    if (!iterTriangles(path, pass1)) return null;
    const pass2 = (a, b, c) => {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const crx = uy * vz - uz * vy, cry = uz * vx - ux * vz, crz = ux * vy - uy * vx;
      const L = Math.hypot(crx, cry, crz);
      if (!L) return;
      const farea = L / 2;
      for (const s of st) {
        const A = rotPoint(a, s.mode), B = rotPoint(b, s.mode), C = rotPoint(c, s.mode);
        const ux2 = B[0] - A[0], uy2 = B[1] - A[1], uz2 = B[2] - A[2];
        const vx2 = C[0] - A[0], vy2 = C[1] - A[1], vz2 = C[2] - A[2];
        const nx2 = uy2 * vz2 - uz2 * vy2, ny2 = uz2 * vx2 - ux2 * vz2, nz2 = ux2 * vy2 - uy2 * vx2;
        const L2 = Math.hypot(nx2, ny2, nz2);
        if (!L2) continue;
        const nz = nz2 / L2;
        const zmin = Math.min(A[2], B[2], C[2]);
        const zmax = Math.max(A[2], B[2], C[2]);
        const bedZ = s.min[2];
        if (Math.abs(nz) > 0.7 && zmax <= bedZ + 0.3) {
          s.contact += farea;
          if (s.mode === 0) {
            if (!s.contactBox) s.contactBox = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
            for (const p of [A, B, C]) {
              for (let i = 0; i < 2; i++) {
                if (p[i] < s.contactBox.min[i]) s.contactBox.min[i] = p[i];
                if (p[i] > s.contactBox.max[i]) s.contactBox.max[i] = p[i];
              }
            }
          }
        }
        if (nz < -sinA && zmin > bedZ + 0.5) s.overhang += farea;
      }
    };
    iterTriangles(path, pass2);
  } catch {
    ok = false;
  }
  if (!ok) return null;

  const orientations = st.map((s) => {
    const size = [s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2]];
    return {
      mode: s.mode, label: s.label, size,
      footprint: size[0] * size[1],
      footprintBox: [size[0], size[1]],
      contact: s.contact,
      contactBox: s.contactBox ? [s.contactBox.max[0] - s.contactBox.min[0], s.contactBox.max[1] - s.contactBox.min[1]] : [0, 0],
      overhang: s.overhang,
      height: size[2],
    };
  });
  return {
    triangles: tris,
    area,
    volume: Math.abs(volume),
    angle,
    orientations,
    asIs: orientations[0],
    // best = least overhang, then most bed contact, then lowest height
    best: [...orientations].sort((a, b) =>
      a.overhang - b.overhang || b.contact - a.contact || a.height - b.height)[0],
  };
}


function pickQuality(files, label) {
  // fine = smallest layer height, standard = closest to a sane 0.20 mm,
  // draft = largest. Vendor sets skip labels (Guider 2s has Detail/Optimal),
  // so a nearest-height match beats picking by list order.
  const withH = files.map((f) => {
    const m = f.match(/(\d+(?:\.\d+)?)mm/i);
    return { f, h: m ? parseFloat(m[1]) : null };
  }).filter((x) => x.h !== null);
  if (!withH.length) return files[0];
  const sorted = [...withH].sort((a, b) => a.h - b.h);
  if (label === "fine") return sorted[0].f;
  if (label === "draft") return sorted[sorted.length - 1].f;
  const target = 0.2;
  return sorted.reduce((best, x) =>
    Math.abs(x.h - target) < Math.abs(best.h - target) ? x : best).f;
}

// --------------------------------------------------------------- resolve

// All machines bundled with the install, parsed once. Base profiles without
// a printable area (e.g. "Flashforge AD5X.json") are nozzle-selection stubs
// that the CLI cannot slice with, so only concrete variants are offered.
let MACHINE_CACHE = null;
function allMachines() {
  if (MACHINE_CACHE) return MACHINE_CACHE;
  const dir = join(PROFILES, "machine");
  MACHINE_CACHE = listJson(dir)
    .filter((f) => !f.startsWith("fdm_"))
    .map((f) => {
      const path = join(dir, f);
      let json;
      try {
        // Some variants (Adventurer 3) keep the printable area in an
        // "fdm_*_common" ancestor, so resolve inherits before filtering.
        json = flattenProfile(path);
      } catch {
        json = jsonRead(path);
      }
      return { file: f, path, json };
    });
  return MACHINE_CACHE;
}

// "Flashforge AD5X 0.4 nozzle" -> "ad5x"; aliases cover the short names used
// in process/filament profile filenames (AD5M, C5, G4P, G3U...).
const MACHINE_ALIASES = {
  ad5m: "adventurer5m", ad5mpro: "adventurer5mpro", ad3: "adventurer3",
  adventurer3series: "adventurer3",
  c5: "creator5", c5p: "creator5pro", g4: "guider4", g4p: "guider4pro", g3u: "guider3ultra",
};
function familyKey(name) {
  let k = String(name || "").toLowerCase().trim();
  k = k.replace(/^ff\s+/, "flashforge ");
  k = k.replace(/^flashforge\s+/, "");
  k = k.replace(/\.json$/, "");
  k = k.replace(/\s+\d+(?:\.\d+)?\s*(?:hf\s+)?nozzle\b/g, "");
  k = k.replace(/\s+\d+(?:\.\d+)?\s*hf\b/g, "");
  k = k.replace(/\s+hf$/, "");
  k = k.replace(/\s+/g, "");
  return MACHINE_ALIASES[k] || k;
}

function machineFamily(machine) {
  return familyKey(machine?.printer_model || machine?.name || "");
}

function resolveMachine(arg) {
  const dir = join(PROFILES, "machine");
  const concrete = allMachines().filter((x) =>
    Array.isArray(x.json.printable_area) && x.json.printable_area.length &&
    Number(x.json.printable_height) > 0);
  if (!concrete.length) throw new Error("No usable machine profiles found in the Flash Studio install.");

  if (!arg) {
    const def = concrete.find((x) => /AD5X 0\.4 nozzle/i.test(x.file)) || concrete[0];
    return def.path;
  }

  const raw = String(arg).trim();
  const want = familyKey(raw);
  let cand = concrete.filter((x) => familyKey(x.file) === want);
  if (!cand.length) {
    cand = concrete.filter((x) => familyKey(x.file).startsWith(want) || x.file.toLowerCase().includes(raw.toLowerCase()));
  }
  if (!cand.length) {
    throw new Error(`No machine matching "${arg}".\nAvailable machines:\n${concrete.map((x) => x.file.replace(/\.json$/i, "")).join("\n")}`);
  }

  // Explicit nozzle size in the request narrows the variants.
  const nm = raw.match(/(\d+(?:\.\d+)?)\s*(?:mm\s*)?(?:hf\s+)?nozzle/i);
  if (nm) {
    const size = parseFloat(nm[1]);
    const f = cand.filter((x) => new RegExp(`\\b${size}\\s*(?:hf\\s+)?nozzle`, "i").test(x.file));
    if (f.length) cand = f;
  }
  // HF ("high flow") is a separate hotend; prefer it only when asked for.
  const wantHF = /\bhf\b/i.test(raw);
  const hf = cand.filter((x) => /\bhf\b/i.test(x.file));
  if (wantHF && hf.length) cand = hf;
  if (!wantHF && cand.length > hf.length) cand = cand.filter((x) => !/\bhf\b/i.test(x.file));

  const pref = cand.find((x) => /0\.4\s*(?:hf\s+)?nozzle/i.test(x.file)) ||
    cand.sort((a, b) => a.file.length - b.file.length)[0];
  return pref.path;
}

function resolveProcess(machinePath, quality = "standard") {
  const machine = flattenProfile(machinePath);
  const machineName = String(machine.name || "");
  const dir = join(PROFILES, "process");
  const files = listJson(dir).filter((f) => !f.startsWith("fdm_"));
  const compatible = [];
  for (const f of files) {
    try {
      const j = flattenProfile(join(dir, f));
      const cp = Array.isArray(j.compatible_printers) ? j.compatible_printers.map((x) => String(x).toLowerCase()) : [];
      if (cp.includes(machineName.toLowerCase())) compatible.push(f);
    } catch {}
  }
  const q = String(quality).toLowerCase();
  const qualityWord = { fine: "Fine", standard: "Standard", draft: "Draft" }[q];
  if (!qualityWord) throw new Error(`quality must be fine|standard|draft, got "${quality}"`);
  if (!compatible.length) {
    throw new Error(`No process profiles compatible with ${machineName}. Run flash_profiles to see what exists.`);
  }
  const ofQuality = compatible.filter((f) => f.includes(qualityWord));
  if (ofQuality.length) return { path: join(dir, pickQuality(ofQuality, q)), substituted: false };
  // No profile with that quality word (e.g. AD5X 0.4 has only Standard/Draft):
  // fall back to the nearest layer height instead of failing the job.
  return { path: join(dir, pickQuality(compatible, q)), substituted: true };
}

// -------------------------------------------------------------- filaments

// Filament files carry their supported machines in `compatible_printers`,
// either directly or through `inherits`. Match on that instead of guessing
// the "@FF AD5X" style suffix, so every Flashforge family resolves correctly.
const COMPAT_CACHE = new Map();
function filamentCompat(path) {
  if (COMPAT_CACHE.has(path)) return COMPAT_CACHE.get(path);
  let out = null;
  try {
    const j = flattenProfile(path);
    if (Array.isArray(j.compatible_printers) && j.compatible_printers.length) {
      out = j.compatible_printers.map((x) => String(x));
    }
  } catch {}
  COMPAT_CACHE.set(path, out);
  return out;
}

function filamentBase(name) {
  return String(name).replace(/\.json$/i, "").replace(/\s*@.*$/, "").trim();
}

function maxFilaments(machine) {
  const nd = Array.isArray(machine?.nozzle_diameter) ? machine.nozzle_diameter.length : 1;
  // single_extruder_multi_material = IFS/AMS-style box; otherwise one entry in
  // nozzle_diameter per physical hotend (Creator 5 has 4, Guider 3 Ultra 2).
  if (String(machine?.single_extruder_multi_material) === "1") return 4;
  return nd >= 2 ? nd : 1;
}

function resolveFilament(arg, machine) {
  const dir = join(PROFILES, "filament");
  const files = listJson(dir).filter((f) => !f.startsWith("fdm_"));
  const machineName = String(machine.name || "").toLowerCase();
  const family = machineFamily(machine);
  const nozzle = parseFloat(nozzleOf(machine));
  const name = arg || "Flashforge PLA Basic";
  const n = String(name).toLowerCase();

  const scoreFile = (f) => {
    const base = filamentBase(f).toLowerCase();
    const full = f.toLowerCase();
    let score = -1;
    if (base === n) score = 120;
    else if (base.includes(n)) score = 90;
    else if (full.includes(n)) score = 70;
    if (score < 0) return null;

    const compat = filamentCompat(join(dir, f));
    if (compat) {
      const ci = compat.map((x) => x.toLowerCase());
      if (ci.includes(machineName)) score += 80;
      else if (compat.some((x) => familyKey(x) === family)) score += 15;
      else score -= 150; // explicitly made for other printers
    } else {
      const suffix = familyKey(f.split("@")[1] || "");
      if (suffix === family) score += 40;
    }
    const m = f.match(/@.*?(\d+(?:\.\d+)?)\s*(?:hf\s+)?nozzle/i);
    if (m) score += Math.abs(parseFloat(m[1]) - nozzle) < 1e-6 ? 20 : -60;
    return score;
  };

  let ranked = [];
  for (const f of files) {
    const score = scoreFile(f);
    if (score !== null) ranked.push({ f, score });
  }
  // Also try the material token, so families without a same-named profile
  // (Adventurer 3 has only "Flashforge PLA.json", not "PLA Basic") still get
  // a compatible filament. Merge by file, keeping the better score.
  const token = (n.match(/(petg|pla|abs|asa|tpu|hips|paht|pa6|pva)/) || [])[0];
  if (token) {
    const seen = new Map(ranked.map((r) => [r.f, r.score]));
    for (const f of files) {
      if (!f.toLowerCase().includes(token)) continue;
      const compat = filamentCompat(join(dir, f));
      if (!compat) continue;
      const ci = compat.map((x) => x.toLowerCase());
      let score = ci.includes(machineName) ? 100 : compat.some((x) => familyKey(x) === family) ? 20 : -100;
      const m = f.match(/@.*?(\d+(?:\.\d+)?)\s*(?:hf\s+)?nozzle/i);
      if (m) score += Math.abs(parseFloat(m[1]) - nozzle) < 1e-6 ? 15 : -40;
      if (!seen.has(f) || seen.get(f) < score) {
        seen.set(f, score);
        const at = ranked.findIndex((r) => r.f === f);
        if (at >= 0) ranked[at].score = score; else ranked.push({ f, score });
      }
    }
  }
  ranked.sort((a, b) => b.score - a.score);
  if (!ranked.length) {
    const near = files.filter((f) => f.toLowerCase().includes(n.split(/\s/)[0])).slice(0, 15);
    throw new Error(`No filament matching "${name}".${near.length ? `\nClose matches:\n${near.join("\n")}` : ""}`);
  }
  return join(dir, ranked[0].f);
}

function resolveFilaments(a, machine) {
  const raw = Array.isArray(a.filaments) && a.filaments.length ? a.filaments : [a.filament];
  const names = raw.map((n) => (n === undefined || n === null ? null : String(n).trim())).filter(Boolean);
  if (!names.length) names.push(null); // use the default PLA profile
  const max = maxFilaments(machine);
  if (names.length > max) {
    throw new Error(`${machine.name} supports at most ${max} filament(s) per job; got ${names.length}.`);
  }
  const out = [];
  for (const name of names) {
    const p = resolveFilament(name, machine);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

function resolveMaterial(a) {
  if (!a.material) return null;
  const key = String(a.material).toLowerCase();
  const cfg = MATERIALS[key];
  if (!cfg) {
    throw new Error(`material must be one of ${Object.keys(MATERIALS).join(", ")} (or omit it and pass filament=<profile>), got "${a.material}"`);
  }
  return { key, ...cfg };
}

function densityOf(filamentType) {
  const t = String(filamentType || "").toUpperCase();
  if (t.includes("PETG")) return 1.27;
  if (t.includes("ABS")) return 1.04;
  if (t.includes("ASA")) return 1.05;
  if (t.includes("TPU")) return 1.20;
  if (t.includes("PLA")) return 1.24;
  return 1.24;
}

// Colors are metadata: the real color comes from the filament loaded in the
// AD5X IFS slot. Still, Flash Studio writes `; filament_colour = ...` into the
// G-code from the filament profile, so let the caller set it.
const COLOR_NAMES = {
  orange: "#FF8C00", red: "#FF0000", yellow: "#FFD700", green: "#00C853",
  blue: "#2196F3", cyan: "#00C1AE", purple: "#9C27B0", pink: "#F48FB1",
  black: "#000000", white: "#FFFFFF", grey: "#9E9E9E", gray: "#9E9E9E",
  brown: "#795548", silver: "#C0C0C0", gold: "#FFD700",
};

function parseColor(value) {
  const s = String(value).trim();
  const named = COLOR_NAMES[s.toLowerCase()];
  if (named) return named;
  if (/^#?[0-9a-f]{6}$/i.test(s)) return "#" + s.replace("#", "").toUpperCase();
  throw new Error(`color must be a name (${Object.keys(COLOR_NAMES).join(", ")}) or #RRGGBB, got "${value}"`);
}

// --------------------------------------------------------------- supports

const SUPPORT_STYLES = {
  tree: ["organic", "tree_slim", "tree_hybrid"],
  normal: ["grid", "snug"],
};

// Numeric `supports` is both a request for tree support and the overhang angle,
// so the geometry analysis must use that angle too.
function supportAngleArg(a) {
  const raw = a.supports === undefined || a.supports === null || a.supports === "" ? null : a.supports;
  const numeric = typeof raw === "number" || (typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim()));
  const angle = numeric
    ? Number(raw)
    : (a.supportAngle !== undefined ? Number(a.supportAngle) : 30);
  if (!Number.isFinite(angle) || angle < 0 || angle > 89) {
    throw new Error(`support angle must be 0..89, got "${numeric ? raw : a.supportAngle}"`);
  }
  return angle;
}

function supportDecision(a, analysis, mat, orientation) {
  const raw = a.supports === undefined || a.supports === null || a.supports === "" ? "auto" : a.supports;
  const numericRaw = typeof raw === "number" || (typeof raw === "string" && /^\d+(\.\d+)?$/.test(raw.trim()));
  const angle = supportAngleArg(a);
  const notes = [];
  if (raw === "none") return { enabled: false, notes };

  let type = null;
  let auto = false;
  if (numericRaw) {
    type = "tree";
  } else if (raw === "tree" || raw === "normal") {
    type = raw;
  } else if (raw === "auto") {
    type = "tree";
    auto = true;
  } else {
    throw new Error(`supports must be none|auto|tree|normal or an angle number, got "${raw}"`);
  }

  let overhang = null;
  if (analysis) {
    overhang = (orientation || analysis.asIs).overhang;
  }
  // Without geometry analysis (3MF/AMF) do not guess: enabling supports
  // blindly wastes filament and scars surfaces. Ask for an explicit choice.
  const threshold = Math.max(40, (analysis?.area || 0) * 0.002);
  let needed;
  if (overhang === null) needed = false;
  else if (orientation && overhang <= Math.max(100, analysis.asIs.overhang * 0.08)) needed = false;
  else needed = overhang > threshold;
  if (auto) {
    if (overhang === null) {
      notes.push("Анализ геометрии недоступен — поддержки не включены автоматически; при свесах задай supports:\"tree\".");
      return { enabled: false, notes, overhang };
    }
    if (!needed) {
      notes.push(`Анализ: свесов >${angle}° почти нет (${overhang.toFixed(1)} мм²) — поддержки не нужны.`);
      return { enabled: false, notes, overhang };
    }
    notes.push(`Анализ: свесы >${angle}° — ${overhang.toFixed(1)} мм², нужны поддержки.`);
  }

  const styleDefault = type === "tree" ? "organic" : "grid";
  const style = a.supportStyle ? String(a.supportStyle) : styleDefault;
  if (!SUPPORT_STYLES[type].includes(style)) {
    throw new Error(`supportStyle for ${type} must be one of ${SUPPORT_STYLES[type].join(", ")}, got "${style}"`);
  }
  return {
    enabled: true, type, style, angle, auto,
    onBuildPlateOnly: a.supportOnBuildPlateOnly === true,
    topZ: a.supportTopZDistance,
    bottomZ: a.supportBottomZDistance,
    xyDistance: a.supportObjectXyDistance,
    basePattern: a.supportBasePattern,
    baseSpacing: a.supportBasePatternSpacing,
    interfaceTop: a.supportInterfaceTopLayers,
    interfaceBottom: a.supportInterfaceBottomLayers,
    interfacePattern: a.supportInterfacePattern,
    interfaceSpacing: a.supportInterfaceSpacing,
    notes, overhang,
  };
}

function brimDecision(a, analysis, mat, orientation) {
  const raw = a.brim === undefined || a.brim === null || a.brim === "" ? "auto" : a.brim;
  const kinds = { none: "no_brim", auto: "auto_brim", outer: "outer_only", ears: "brim_ears" };
  if (!kinds[raw]) throw new Error(`brim must be auto|none|outer|ears, got "${raw}"`);
  if (raw === "none") return { type: "no_brim", notes: [] };
  if (raw === "outer" || raw === "ears") {
    return { type: kinds[raw], width: a.brimWidth, gap: a.brimGap, notes: [] };
  }

  // "auto": keep the profile default unless the part looks warp-prone.
  if (!analysis) return { type: "auto_brim", width: a.brimWidth, gap: a.brimGap, notes: [] };
  const o = orientation || analysis.asIs;
  const minXY = Math.max(1, Math.min(o.footprintBox[0], o.footprintBox[1]));
  const contactRatio = o.footprint > 0 ? o.contact / o.footprint : 0;
  const tall = o.height / minXY > 4;
  const smallContact = o.contact > 0 && contactRatio < 0.3;
  const tinyContact = o.contact < 30;
  if (tall || smallContact || tinyContact) {
    const width = a.brimWidth !== undefined ? Number(a.brimWidth) : (mat && (mat.key === "abs" || mat.key === "asa") ? 10 : 8);
    const why = tinyContact ? "почти точечное пятно контакта" : smallContact ? `малая площадь контакта (${Math.round(contactRatio * 100)}% пятна)` : `высокая деталь (${(o.height / minXY).toFixed(1)}:1)`;
    return {
      type: "outer_only", width, gap: a.brimGap !== undefined ? a.brimGap : 0.1,
      notes: [`Авто-брим: ${why} — внешний брим ${width} мм.`],
    };
  }
  return { type: "auto_brim", width: a.brimWidth, gap: a.brimGap, notes: [] };
}

// ------------------------------------------------------------- 3MF writing

// A plate of several parts can only be described properly in 3MF: a merged STL
// loses the per-object identity that material assignment and placement rely on.
// So the server writes 3MF as well as reading it.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Minimal ZIP writer: deflate when it pays, store otherwise. Three entries are
// enough for a valid 3MF package.
function writeZip(path, entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, "utf8");
    const deflated = deflateRawSync(data, { level: 9 });
    const zipIt = deflated.length < data.length;
    const body = zipIt ? deflated : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);              // UTF-8 file names
    local.writeUInt16LE(zipIt ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(zipIt ? 8 : 0, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += local.length + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  writeFileSync(path, Buffer.concat([...parts, cd, eocd]));
}

const num = (v) => String(Math.round(v * 1000) / 1000);
const xmlEsc = (s) => String(s == null ? "" : s)
  .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

// De-duplicated vertices + triangle indices + bounds for one mesh.
function meshTopology(path) {
  const verts = [], tris = [], seen = new Map();
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const idOf = (p) => {
    const key = `${num(p[0])}|${num(p[1])}|${num(p[2])}`;
    let i = seen.get(key);
    if (i === undefined) {
      i = verts.length;
      seen.set(key, i);
      verts.push(p);
      for (let k = 0; k < 3; k++) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
    }
    return i;
  };
  iterTriangles(path, (a, b, c) => {
    tris.push([idOf(a), idOf(b), idOf(c)]);
  });
  if (!tris.length) return null;
  return {
    verts, tris, min, max,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
  };
}

// Item transform for one placement: rotate about Z, drop the part on the plate,
// put its bounding-box min corner at (x, y) in bed-corner coordinates. Written
// in the layout load3mf/applyTransform read: 3x3 column-major, translation last
// (see applyTransform). `scale` is a uniform scale applied before the move.
function zRotMatrix(rot, min, max, x, y, scale = 1) {
  const s = Number(scale) || 1;
  const tz = -min[2] * s;
  if (rot === 90) return [0, s, 0, -s, 0, 0, 0, 0, s, x + max[1] * s, y - min[0] * s, tz];
  if (rot === 180) return [-s, 0, 0, 0, -s, 0, 0, 0, s, x + max[0] * s, y + max[1] * s, tz];
  if (rot === 270) return [0, -s, 0, s, 0, 0, 0, 0, s, x - min[1] * s, y + max[0] * s, tz];
  return [s, 0, 0, 0, s, 0, 0, 0, s, x - min[0] * s, y - min[1] * s, tz];
}

// placements: [{ topo, name, x, y, rot }] -> multi-object 3MF (one <object> per
// unique mesh, one <item> per copy).
function writeMulti3mf(path, placements) {
  const ids = new Map();
  let nextId = 1;
  const objects = [], items = [];
  for (const pl of placements) {
    let id = ids.get(pl.topo);
    if (id === undefined) {
      id = nextId++;
      ids.set(pl.topo, id);
      const vs = pl.topo.verts.map((p) => `<vertex x="${num(p[0])}" y="${num(p[1])}" z="${num(p[2])}"/>`).join("");
      const ts = pl.topo.tris.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("");
      objects.push(`<object id="${id}" type="model" name="${xmlEsc(pl.name)}"><mesh>${vs}${ts}</mesh></object>`);
    }
    const m = zRotMatrix(pl.rot, pl.topo.min, pl.topo.max, pl.x, pl.y, pl.scale);
    items.push(`<item objectid="${id}" transform="${m.map(num).join(" ")}"/>`);
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">` +
    `<resources>${objects.join("")}</resources><build>${items.join("")}</build></model>`;
  writeZip(path, [
    { name: "[Content_Types].xml", data:
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>` },
    { name: "_rels/.rels", data:
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Target="/3D/3dmodel.model" Id="rel0" ` +
      `Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>` },
    { name: "3D/3dmodel.model", data: model },
  ]);
  return path;
}


// ------------------------------------------------------------ bed packing

// Shelf packing with 90-degree rotation. Sizes handed in already include the
// brim border, because a brim eats bed area exactly like the part itself.
// `soft` keeps placing the remaining parts on new rows instead of failing the
// whole layout, so the caller can report what fits and what has to wait.
function packShelves(items, W, D, gap, tryRotate, soft) {
  const rows = [];
  const unplaced = [];
  for (const it of items) {
    let best = null;
    for (let ri = 0; ri < rows.length; ri++) {
      const r = rows[ri];
      for (const rot of tryRotate ? [0, 90] : [0]) {
        const w = rot === 90 ? it.d : it.w;
        const dd = rot === 90 ? it.w : it.d;
        const used = r.width + gap + w;
        if (used > W + 1e-6) continue;
        const grow = Math.max(0, dd - r.depth);
        // Prefer not to grow the row, then fill the row, then use upper rows.
        const score = grow * 1000 + ri * 10 - (W - used) * 0.01;
        if (!best || score < best.score) best = { ri, rot, w, dd, used, score };
      }
    }
    if (best) {
      const r = rows[best.ri];
      r.items.push({ item: it, rot: best.rot, w: best.w, d: best.dd, x: r.width + gap });
      r.width = best.used;
      r.depth = Math.max(r.depth, best.dd);
      continue;
    }
    const w0 = it.w, d0 = it.d;
    const fitsAlone = (w0 <= W + 1e-6 && d0 <= D + 1e-6) ||
      (tryRotate && d0 <= W + 1e-6 && w0 <= D + 1e-6);
    if (!fitsAlone) {
      unplaced.push(it);
      if (!soft) return null;
      continue;
    }
    const rot = tryRotate && w0 > W ? 90 : 0;
    const w = rot === 90 ? d0 : w0, dd = rot === 90 ? w0 : d0;
    const depth = rows.reduce((s, r) => s + r.depth, 0) + gap * (rows.length + 1) + dd;
    if (depth > D + 1e-6) {
      unplaced.push(it);
      if (!soft) return null;
      continue;
    }
    rows.push({ items: [{ item: it, rot, w, d: dd, x: 0 }], width: w, depth: dd });
  }
  let y = 0;
  for (const r of rows) {
    for (const p of r.items) p.y = y;
    y += r.depth + gap;
  }
  const totalDepth = rows.length ? y - gap : 0;
  const totalWidth = rows.length ? Math.max(...rows.map((r) => r.width)) : 0;
  return { rows, totalDepth, totalWidth, unplaced };
}

// Tries several orderings and both rotation policies, keeps the flattest plate.
function packPlate(items, W, D, gap, tryRotate, soft) {
  const orders = [
    [...items].sort((a, b) => Math.max(b.w, b.d) - Math.max(a.w, a.d)),
    [...items].sort((a, b) => b.w * b.d - a.w * a.d),
    [...items].sort((a, b) => b.w - a.w),
    [...items].sort((a, b) => Math.min(b.w, b.d) - Math.min(a.w, a.d)),
  ];
  let best = null;
  for (const order of orders) {
    for (const rot of tryRotate ? [true, false] : [false]) {
      const r = packShelves(order, W, D, gap, rot, soft);
      if (!r) continue;
      const placed = r.rows.reduce((s, row) => s + row.items.length, 0);
      if (!best || placed > best.placed ||
          (placed === best.placed && r.totalDepth < best.totalDepth - 1e-9)) {
        best = { ...r, placed };
      }
    }
  }
  return best;
}


// -------------------------------------------------------------- g-code audit

// Independent second look at a finished .gcode: what the file actually does,
// not what the settings claim. This catches what a preview does not show —
// the fan blowing on the first layer, supports that were requested but never
// generated, colours that never change tool, a brim running off the plate.
function auditGcode(path, opts = {}) {
  const bed = Number(opts.bed) || 220;
  const maxFilaments = Number(opts.maxFilaments) || 4;
  const g = readFileSync(path, "utf8");
  const head = g.slice(0, 60000);
  const key = (name) => (head.match(new RegExp("^;\\s*" + name + "\\s*=\\s*(.+)$", "m")) || [])[1]?.trim() || "";
  const notes = [], warnings = [];

  let layer = 0, sec = "";
  const typeCount = {};
  // Min/max tracked in the loop: a 10 MB plate has hundreds of thousands of
  // moves, and Math.min(...xs) over an array that size overflows the stack.
  const xy = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, seen: false };
  const hot = [], beds = [];
  let x = 0, y = 0, firstFanOn = null, m600 = 0, toolIdx = new Set();
  // Where inside its layer the fan first switched on: a fan that ramps up after
  // 95% of layer 1 does not touch the freshly laid first layer, a fan at the
  // start of it does. Same layer number, different print.
  let firstFanOnPos = 0, movesInLayer = 0;
  const layerMoves = {};
  for (const line of g.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    if (s[0] === ";") {
      if (/^;Z:/i.test(s)) {
        layerMoves[layer] = movesInLayer;
        movesInLayer = 0;
        layer++;
      }
      const m = /^;\s*TYPE:\s*(.+)$/i.exec(s);
      if (m) {
        sec = m[1].trim().toLowerCase();
        typeCount[sec] = (typeCount[sec] || 0) + 1;
      }
      continue;
    }
    let m = /^M10[49]\b.*?S(\d+)/.exec(s);
    if (m) { hot.push(+m[1]); continue; }
    m = /^M1[49]0\b.*?S(\d+)/.exec(s);
    if (m) { beds.push(+m[1]); continue; }
    if (/^M106\b/.test(s)) {
      const v = /S(\d+)/.exec(s);
      if (v && +v[1] > 0 && firstFanOn === null) { firstFanOn = layer; firstFanOnPos = movesInLayer; }
      continue;
    }
    if (/^M600\b/.test(s)) { m600++; continue; }
    m = /^T(\d+)\b/.exec(s);
    if (m) { toolIdx.add(+m[1]); continue; }
    if (s[0] !== "G" || (s[1] !== "0" && s[1] !== "1")) continue;
    let nx = x, ny = y, e = null;
    for (const t of s.split(/\s+/).slice(1)) {
      if (t[0] === "X") nx = parseFloat(t.slice(1));
      else if (t[0] === "Y") ny = parseFloat(t.slice(1));
      else if (t[0] === "E") e = parseFloat(t.slice(1));
    }
    if (s[1] === "1" && e !== null && e > 0) movesInLayer++;
    if (s[1] === "1" && e !== null && e > 0 && !/^(custom|purge|wipe)/.test(sec)) {
      xy.seen = true;
      if (nx < xy.minX) xy.minX = nx;
      if (nx > xy.maxX) xy.maxX = nx;
      if (ny < xy.minY) xy.minY = ny;
      if (ny > xy.maxY) xy.maxY = ny;
    }
    x = nx; y = ny;
  }

  const filamentIds = key("filament_settings_id").split(";").filter((s) => s.trim());
  const types = key("filament_type").split(";").filter((s) => s.trim());
  const supportSegs = Object.entries(typeCount)
    .filter(([k]) => /^support/.test(k)).reduce((s, [, v]) => s + v, 0);
  const toolSwitches = m600 + [...toolIdx].filter((i) => i > 0).length + (typeCount.toolchange || 0);
  const declaredLayers = Number((key("total layer number") || "").match(/\d+/)?.[0]) || 0;
  const fanOffLayers = Number(key("close_fan_the_first_x_layers")) || 0;
  // "in the tail of the layer" needs a layer that is long enough to have a tail.
  const fanMoves = firstFanOn === null ? 0 : layerMoves[firstFanOn] || 0;
  const fanTail = firstFanOn !== null && fanMoves >= 10 && firstFanOnPos / fanMoves >= 0.7;
  const ilh = Number(key("initial_layer_print_height")) || 0;
  const firstZ = Number((g.match(/^;Z:([\d.]+)/m) || [])[1]) || 0;

  const facts = {
    machine: key("printer_model"),
    nozzleDiameter: key("nozzle_diameter"),
    filament: key("filament_settings_id"),
    filamentTypes: types.join("/"),
    process: key("print_settings_id"),
    layerHeight: key("layer_height"),
    initialLayerHeight: ilh || key("initial_layer_print_height"),
    initialLayerSpeed: key("initial_layer_speed"),
    brim: key("brim_type"),
    brimWidth: key("brim_width"),
    enableSupport: key("enable_support"),
    supportTopZ: key("support_top_z_distance"),
    primeTower: key("enable_prime_tower"),
    ironing: key("ironing_type"),
    layers: layer,
    nozzleTemps: [...new Set(hot)].sort((a, b) => a - b),
    bedTemps: [...new Set(beds)].sort((a, b) => a - b),
    fanFirstOnLayer: firstFanOn,
    fanFirstOnTail: fanTail,
    supportSegments: supportSegs,
    toolSwitches,
    materialsRequested: Math.max(filamentIds.length, types.length),
    types: Object.entries(typeCount).map(([k, v]) => `${k} ${v}`).join(", "),
    footprint: xy.seen ? { minX: xy.minX, maxX: xy.maxX, minY: xy.minY, maxY: xy.maxY } : null,
  };

  if (!beds.length) warnings.push("В файле нет ни одной команды нагрева стола (M140/M190) — деталь не прилипнет.");
  if (hot.length && Math.max(...hot) < 190) warnings.push(`Сопло максимум ${Math.max(...hot)} °C — подозрительно низкая температура.`);
  // The fan question is material-specific: PLA wants it from layer one, PETG
  // and friends lose first-layer adhesion when it blows that early. Slicers also
  // ramp the fan up at the very end of a layer (the shipped Flashforge HS PETG
  // profile does exactly that with close_fan_the_first_x_layers=1), and that
  // does not hurt a layer that has already been printed.
  const petgLike = /petg|abs|asa|pc|nylon/i.test(types.join(" "));
  if (firstFanOn !== null && firstFanOn <= Math.max(1, fanOffLayers)) {
    if (fanTail) {
      notes.push(`Обдув разгоняется в конце слоя ${firstFanOn}, а не в его начале — первый слой это не срывает.`);
    } else if (petgLike) {
      warnings.push(fanOffLayers >= 1
        ? `Обдув включён на слое ${firstFanOn}, хотя профиль держит его выключенным первые ${fanOffLayers} слоя — у ${types.join("/")} первый слой от этого отклеивается.`
        : `${types.join("/")}: обдув работает уже на первом слое — первый слой отклеится.`);
    } else if (fanOffLayers >= 2) {
      warnings.push(`Обдув включён на слое ${firstFanOn}, хотя запрошен выключенным первые ${fanOffLayers} слоя.`);
    } else {
      notes.push("Обдув включён с первого слоя — для PLA это нормально, для PETG/ABS нет.");
    }
  }
  if (firstFanOn === null) notes.push("Обдув за весь файл ни разу не включался — верхние слои и мосты будут рыхлыми.");
  if (facts.enableSupport === "1" && supportSegs === 0) {
    notes.push("Поддержки включены в настройках, но сегментов поддержки в файле нет — свесов не нашлось (проверь, что они и правда не нужны).");
  }
  if (facts.enableSupport === "0" && supportSegs > 0) {
    warnings.push(`Поддержки выключены в настройках, но в файле ${supportSegs} сегментов поддержки — он нарезан другим профилем.`);
  }
  if (facts.ironing && facts.ironing !== "no ironing" && !typeCount.ironing) {
    warnings.push(`Утюжка заявлена (${facts.ironing}), но сегментов Ironing в файле нет.`);
  }
  if (facts.brim && facts.brim !== "no_brim" && !typeCount.brim) {
    warnings.push(`Брим заявлен (${facts.brim}), но сегментов Brim в файле нет.`);
  }
  if (declaredLayers && Math.abs(declaredLayers - layer) > 1) {
    warnings.push(`Слоёв в теле файла ${layer}, в заголовке заявлено ${declaredLayers} — файл обрезан или повреждён.`);
  }
  if (ilh && firstZ && Math.abs(firstZ - ilh) > 1e-3) {
    notes.push(`Первый слой в файле ${firstZ.toFixed(3)} мм, в заголовке ${ilh} мм (GUI ограничивает высоту первого слоя двумя слоями основного).`);
  }
  if (facts.footprint) {
    const f = facts.footprint;
    const margin = Math.min(f.minX, f.minY, bed - f.maxX, bed - f.maxY);
    if (f.minX < -0.01 || f.minY < -0.01 || f.maxX > bed + 0.01 || f.maxY > bed + 0.01) {
      warnings.push(`Сегменты вне стола ${bed}x${bed}: X ${f.minX.toFixed(1)}..${f.maxX.toFixed(1)}, Y ${f.minY.toFixed(1)}..${f.maxY.toFixed(1)} — раскладка или брим вылезли за край.`);
    } else if (margin < 2) {
      warnings.push(`Наименьший отступ от края всего ${margin.toFixed(1)} мм — рядом клипсы и край пластины.`);
    }
  }
  if (facts.materialsRequested > 1) {
    if (facts.primeTower === "0") {
      warnings.push(`Материалов ${facts.materialsRequested}, но чистящая башня выключена — смена цвета будет мазать по детали.`);
    }
    if (toolSwitches === 0) {
      warnings.push(`Запрошено ${facts.materialsRequested} материала, но в файле ни одной смены инструмента: объектам нужно явно назначить экструдер (одиночный STL красится одним материалом).`);
    }
    if (facts.materialsRequested > maxFilaments) {
      warnings.push(`Материалов ${facts.materialsRequested}, а подач у машины ${maxFilaments}.`);
    }
  }
  const tail = g.trimEnd().split("\n").slice(-25).join("\n");
  if (!/EXECUTABLE_BLOCK_END|M104 S0|M140 S0|end_at|G28/.test(tail)) {
    warnings.push("Файл не заканчивается парковкой и остыванием — возможен обрыв при записи.");
  }
  return { facts, notes, warnings };
}

function auditText(a) {
  const lines = ["Audit:"];
  const f = a.facts;
  lines.push(`  слоёв ${f.layers}, шаг ${f.layerHeight || "?"}, первый слой ${f.initialLayerHeight || "?"} мм @ ${f.initialLayerSpeed || "?"} мм/с`);
  const fanWhen = f.fanFirstOnLayer === null ? "не включается"
    : `слоя ${f.fanFirstOnLayer} (${f.fanFirstOnTail ? "конец слоя" : "начало слоя"})`;
  lines.push(`  сопло ${f.nozzleTemps.join("/") || "?"} °C, стол ${f.bedTemps.join("/") || "?"} °C, обдув с ${fanWhen}`);
  lines.push(`  сегменты: ${f.types || "—"}`);
  lines.push(`  материалов ${f.materialsRequested}, смен инструмента ${f.toolSwitches}, prime tower ${f.primeTower === "0" ? "выключен" : "включён"}`);
  if (f.footprint) {
    lines.push(`  пятно X ${f.footprint.minX.toFixed(1)}..${f.footprint.maxX.toFixed(1)}, Y ${f.footprint.minY.toFixed(1)}..${f.footprint.maxY.toFixed(1)}`);
  }
  for (const n of a.notes) lines.push("  note: " + n);
  for (const w of a.warnings) lines.push("  ВНИМАНИЕ: " + w);
  if (!a.notes.length && !a.warnings.length) lines.push("  замечаний нет");
  return lines.join("\n");
}


// ---------------------------------------------------------------- flash_pack

// Fit a whole set of parts on one plate before slicing: the brim border is
// part of the footprint, the plate is packed with 90-degree rotation allowed,
// and the answer is concrete coordinates the slicer understands.
async function toolPack(a = {}) {
  const machinePath = resolveMachine(a.machine);
  const machine = flattenProfile(machinePath);
  const lim = machineLimits(machine);
  const numOr = (v, d) => (v === undefined || v === null || v === "" ? d : Number(v));
  const margin = numOr(a.margin, 3);
  const gap = numOr(a.gap, 5);
  const brimW = numOr(a.brim, 0);
  const brimGap = numOr(a.brimGap, 0);
  const rotate = a.rotate !== false;
  const pad = brimW + brimGap;
  if (!Number.isFinite(margin) || margin < 0) throw new Error("margin must be a non-negative number of mm.");
  if (!Number.isFinite(gap) || gap < 0) throw new Error("gap must be a non-negative number of mm.");

  const specs = [];
  if (Array.isArray(a.items) && a.items.length) {
    for (const it of a.items) {
      if (!it || !it.mesh) throw new Error("items[] entries need a `mesh` path.");
      specs.push(it);
    }
  } else if (Array.isArray(a.meshes) && a.meshes.length) {
    for (const msh of a.meshes) specs.push({ mesh: msh });
  } else if (a.mesh) {
    specs.push({ mesh: a.mesh });
  } else {
    throw new Error("Provide `meshes` (paths) or `items` ([{mesh, count, name, scale}]).");
  }

  const items = [], warnings = [], notes = [];
  const topos = new Map();
  for (const spec of specs) {
    const p = resolve(process.cwd(), spec.mesh);
    if (!existsSync(p)) throw new Error(`No such file: ${p}`);
    if (!MESHES.includes(extname(p).toLowerCase())) {
      throw new Error(`Unsupported input "${p}". Supported: ${MESHES.join(", ")}`);
    }
    let topo = topos.get(p);
    if (topo === undefined) {
      try { topo = meshTopology(p); } catch { topo = null; }
      if (!topo) topo = meshBounds(p) ? { size: meshBounds(p).size, min: null, max: null } : null;
      topos.set(p, topo);
    }
    if (!topo || !topo.size) return text(`Не удалось прочитать геометрию ${p}.`, true);
    const count = Math.max(1, Math.round(numOr(spec.count, 1)));
    const scale = numOr(spec.scale, 1);
    if (!Number.isFinite(scale) || scale <= 0) throw new Error(`scale for ${p} must be > 0.`);
    if (scale !== 1 && a.out) {
      notes.push(`${basename(p)}: масштаб x${scale} записан в transform объекта 3MF.`);
    }
    const label = spec.name || basename(p, extname(p));
    const raw = [topo.size[0] * scale, topo.size[1] * scale];
    const h = topo.size[2] * scale;
    if (h > lim.h + 0.01) warnings.push(`${label}: высота ${h.toFixed(1)} мм больше высоты печати ${lim.h} мм.`);
    for (let i = 0; i < count; i++) {
      items.push({
        label: count > 1 ? `${label} #${i + 1}` : label, base: label, path: p, topo, scale,
        w: raw[0] + 2 * pad, d: raw[1] + 2 * pad, raw, h,
      });
    }
  }

  const W = lim.w - 2 * margin, D = lim.d - 2 * margin;
  if (W <= 0 || D <= 0) throw new Error(`margin ${margin} мм leaves no printable area on ${Math.round(lim.w)}x${Math.round(lim.d)}.`);
  const plan = packPlate(items, W, D, gap, rotate, true);
  if (!plan || !plan.rows.length) {
    return text([
      `Ни одно изделие не встаёт на стол ${Math.round(lim.w)} x ${Math.round(lim.d)} мм`,
      `с отступом ${margin} и зазором ${gap} (брим ${brimW} мм, gap ${brimGap}).`,
      `Самое маленькое изделие: ${Math.min(...items.map((i) => Math.min(i.w, i.d))).toFixed(1)} мм в узком месте.`,
      `Уменьши брим, зазор или масштаб, либо разбей заказ на несколько столов.`,
    ].join("\n"), true);
  }

  const placements = [];
  for (const r of plan.rows) {
    for (const p of r.items) {
      placements.push({
        label: p.item.label, base: p.item.base, path: p.item.path, topo: p.item.topo, scale: p.item.scale,
        rot: p.rot, w: p.w, d: p.d, raw: p.item.raw, h: p.item.h,
        x: margin + p.x + pad, y: margin + p.y + pad,
        cx: margin + p.x + p.w / 2, cy: margin + p.y + p.d / 2,
      });
    }
  }

  const needArea = items.reduce((s, i) => s + i.w * i.d, 0) + gap * gap * Math.max(0, items.length - 1);
  const freeArea = (W + gap) * (D + gap);
  const kFit = Math.min(1, Math.floor(Math.sqrt(freeArea / Math.max(1, needArea)) * 100) / 100);
  const unplaced = plan.unplaced || [];
  if (unplaced.length) {
    const uniq = [...new Set(unplaced.map((i) => i.base))];
    warnings.push(`Не влезает: ${uniq.join(", ")} (${unplaced.length} шт).`);
    if (kFit < 1) warnings.push(`Единый масштаб x${kFit.toFixed(2)} может вместить всё — повтори со scale.`);
    if (brimW > 0) warnings.push(`Брим ${brimW} мм съедает ${2 * pad} мм на изделие; без него площадь заметно свободнее.`);
    warnings.push("Или разбей заказ: часть моделей на этот стол, остальное — вторым столом.");
  }

  let capacity = null;
  if (specs.length && placements.length) {
    const big = items.reduce((m, i) => (i.w * i.d > m.w * m.d ? i : m), items[0]);
    const copies = Array.from({ length: 24 }, () => ({ ...big, label: "probe" }));
    const probe = packShelves(copies, W, D, gap, rotate, true);
    capacity = probe ? probe.rows.reduce((s, r) => s + r.items.length, 0) : 0;
  }

  let written = "";
  if (a.out) {
    const out = isAbsolute(a.out) ? a.out : resolve(process.cwd(), a.out);
    mkdirSync(dirname(out), { recursive: true });
    try {
      writeMulti3mf(out, placements.map((p) => ({ topo: p.topo, name: p.base, x: p.x, y: p.y, rot: p.rot, scale: p.scale })));
      written = out;
    } catch (e) {
      warnings.push(`Не удалось записать 3MF: ${e.message}`);
    }
  }

  const rowsCount = plan.rows.length;
  const footprintW = Math.max(...plan.rows.map((r) => r.width));
  const fill = 100 * placements.reduce((s, p) => s + p.w * p.d, 0) / (lim.w * lim.d);
  if (brimW === 0) notes.push("Брим не задан: посчитано по голым габаритам. Для адгезии на нескольких изделиях обычно нужен хотя бы 5 мм.");
  if (gap === 0) notes.push("Зазор 0: соседние бримы слипаются в одно пятно — снимать деталь будет сложнее.");
  if (written) notes.push("В 3MF у каждого изделия свой объект: экструдер/цвет назначаются в объекте, а не в STL.");
  notes.push("Координаты даны от угла стола; слайсер может отцентрировать всю группу целиком — относительное расположение и зазоры сохраняются.");
  if (a.slice !== false && written) notes.push(`Дальше: flash_slice {"stl":"${written.replace(/\\/g, "\\\\")}", "material": "..."} — стол режется как один проект.`);

  return text([
    `Plate:     ${basename(machinePath, ".json")} (${Math.round(lim.w)} x ${Math.round(lim.d)} x ${Math.round(lim.h)} мм)`,
    `Items:     ${placements.length} размещено${unplaced.length ? `, ${unplaced.length} не влезло` : ""}`,
    `Bed rules: отступ ${margin} мм, зазор ${gap} мм, брим ${brimW} мм (gap ${brimGap}) → пояс +${2 * pad} мм на изделие, поворот ${rotate ? "разрешён" : "запрещён"}`,
    `Footprint: ${footprintW.toFixed(1)} x ${plan.totalDepth.toFixed(1)} мм, заполнение стола ${fill.toFixed(0)}% (${rowsCount} рядов${capacity !== null ? `, максимум ${capacity} таких изделий` : ""})`,
    "",
    "Раскладка (X/Y — центр изделия от угла стола, координаты G-code):",
    ...placements.map((p) => `  ${p.label.padEnd(22)} X ${p.cx.toFixed(1).padStart(7)}  Y ${p.cy.toFixed(1).padStart(7)}  ` +
      `поворот ${p.rot}°  ${p.raw[0].toFixed(1)} x ${p.raw[1].toFixed(1)} x ${p.h.toFixed(1)} мм  min (${p.x.toFixed(1)}, ${p.y.toFixed(1)})`),
    unplaced.length ? "\nНе размещено: " + unplaced.map((i) => i.label).join(", ") : "",
    written ? `\nWrote:     ${written}` : "",
    notes.length ? "\nNotes:\n" + notes.map((n) => "  - " + n).join("\n") : "",
    warnings.length ? "\nWarnings:\n" + warnings.map((w) => "  - " + w).join("\n") : "",
  ].join("\n"));
}

// ----------------------------------------------------------------- slice

function buildProcessOverrides(profile, a, ctx = {}) {
  const p = profile;
  const sup = ctx.supports;
  if (sup && sup.enabled) {
    p.enable_support = "1";
    p.support_type = sup.type === "tree" ? "tree(auto)" : "normal(auto)";
    p.support_style = sup.style;
    p.support_threshold_angle = String(sup.angle);
    p.support_on_build_plate_only = sup.onBuildPlateOnly ? "1" : "0";
    p.support_top_z_distance = String(sup.topZ ?? ctx.mat?.supportGap ?? 0.18);
    if (sup.bottomZ !== undefined) p.support_bottom_z_distance = String(Number(sup.bottomZ));
    if (sup.xyDistance !== undefined) p.support_object_xy_distance = String(Number(sup.xyDistance));
    if (sup.basePattern) p.support_base_pattern = String(sup.basePattern);
    if (sup.baseSpacing !== undefined) p.support_base_pattern_spacing = String(Number(sup.baseSpacing));
    if (sup.interfaceTop !== undefined) p.support_interface_top_layers = String(Number(sup.interfaceTop));
    if (sup.interfaceBottom !== undefined) p.support_interface_bottom_layers = String(Number(sup.interfaceBottom));
    if (sup.interfacePattern) p.support_interface_pattern = String(sup.interfacePattern);
    if (sup.interfaceSpacing !== undefined) p.support_interface_spacing = String(Number(sup.interfaceSpacing));
  } else {
    p.enable_support = "0";
  }
  if (a.fuzzySkin && a.fuzzySkin !== "none") {
    p.fuzzy_skin = a.fuzzySkin;
    p.fuzzy_skin_thickness = String(a.fuzzySkinThickness ?? 0.3);
    p.fuzzy_skin_point_distance = String(a.fuzzySkinPointDistance ?? 0.8);
  }
  if (a.infill !== undefined && a.infill !== null && a.infill !== "") {
    const pct = Number(a.infill);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      throw new Error(`infill must be a percentage from 0 to 100, got "${a.infill}"`);
    }
    p.sparse_infill_density = `${pct}%`;
  }
  // Bed-adhesion controls for tall/thin parts that lift off the plate.
  // Flash Studio honors auto_brim / no_brim / outer_only; brim_ears without
  // painted ear points behaves like a plain brim, so it is only an alias.
  if (ctx.brim) {
    p.brim_type = ctx.brim.type;
    if (ctx.brim.width !== undefined) p.brim_width = String(Number(ctx.brim.width));
    if (ctx.brim.gap !== undefined) p.brim_object_gap = String(Number(ctx.brim.gap));
  }
  if (a.brimWidth !== undefined) p.brim_width = String(Number(a.brimWidth));
  if (a.brimGap !== undefined) p.brim_object_gap = String(Number(a.brimGap));
  if (a.firstLayerSpeed !== undefined) p.initial_layer_speed = String(Number(a.firstLayerSpeed));
  if (a.closeFanLayers !== undefined) p.close_fan_the_first_x_layers = String(Number(a.closeFanLayers));
  if (a.raft === true) p.raft_layers = "3";
  else if (typeof a.raft === "number" && a.raft > 0) p.raft_layers = String(Math.round(a.raft));
  return profile;
}


const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

const APPLIED_KEYS = [
  "enable_support", "support_type", "support_style", "support_threshold_angle", "support_on_build_plate_only",
  "support_top_z_distance", "support_object_xy_distance", "support_interface_top_layers",
  "support_interface_pattern", "brim_type", "brim_width", "raft_layers", "spiral_mode",
  "wall_loops", "layer_height", "enable_prime_tower", "initial_layer_print_height",
  "initial_layer_speed", "ironing_type",
];

function appliedSettings(gcodeFile) {
  const head = readFileSync(gcodeFile, "utf8").slice(0, 60000);
  const out = {};
  for (const k of APPLIED_KEYS) {
    const m = head.match(new RegExp("^; " + k + " = (.*)$", "m"));
    if (m) out[k] = m[1].trim();
  }
  return out;
}

function parseSummary(gcodeFile) {
  const g = readFileSync(gcodeFile, "utf8");
  const head = g.slice(0, 30000);
  const grab = (re) => (head.match(re) || [])[1]?.trim() || "";
  const bed = (g.match(/^M190 S(\d+)/m) || [])[1];
  const noz = (g.match(/^M109 S(\d+)/m) || [])[1];
  const layers = grab(/total layer number:\s*(\d+)/i) || grab(/total layers count:\s*(\d+)/i);
  const filamentType = grab(/filament_type = (\S+)/i);

  // Material actually extruded as support / brim / raft.
  let sec = "";
  let supportE = 0, brimE = 0, raftE = 0, totalE = 0;
  for (const line of g.split("\n")) {
    if (line.startsWith(";TYPE:")) { sec = line.slice(6).trim(); continue; }
    if (!line.startsWith("G1 ")) continue;
    const m = line.match(/\bE(-?(?:\d+(?:\.\d+)?|\.\d+))/);
    if (!m) continue;
    const e = Number(m[1]);
    if (e <= 0) continue;
    totalE += e;
    if (sec === "Support" || sec === "Support interface") supportE += e;
    else if (sec === "Brim") brimE += e;
    else if (sec === "Raft") raftE += e;
  }
  const dens = densityOf(filamentType);
  const grams = (mm) => mm * Math.PI * 0.875 * 0.875 / 1000 * dens; // 1.75 mm filament -> g
  // G-code E values and the slicer's own filament estimate do not always use
  // the same flow reference (tree supports especially). Use the slicer total
  // and the E share of each feature, so support/brim weights stay consistent.
  const totalG = Number(grab(/total filament used \[g\] = ([\d.]+)/i)) || 0;
  const shareG = (mm) => {
    if (totalE > 0 && totalG > 0) return ((mm / totalE) * totalG).toFixed(2);
    return mm > 0 ? grams(mm).toFixed(2) : "";
  };
  const supportG = shareG(supportE);
  const brimG = shareG(brimE);
  const raftG = shareG(raftE);

  return {
    time: grab(/estimated printing time \(normal mode\) = ([^\n]+)/i),
    firstLayerTime: grab(/estimated first layer printing time \(normal mode\) = ([^\n]+)/i),
    layers,
    filamentMm: grab(/filament used \[mm\] = ([\d.]+)/i),
    filamentMl: grab(/filament used \[cm3\] = ([\d.]+)/i),
    filamentG: grab(/total filament used \[g\] = ([\d.]+)/i),
    filamentType,
    infill: grab(/sparse_infill_density = (\S+)/i),
    supportG,
    brimG,
    raftG,
    bed: bed || "",
    nozzle: noz || "",
    sizeKb: Math.round(statSync(gcodeFile).size / 1024),
  };
}


function locateInput(a) {
  if (!a.stl) throw new Error("Provide `stl` (path to a mesh).");
  const p = resolve(process.cwd(), a.stl);
  if (!existsSync(p)) throw new Error(`No such file: ${p}`);
  if (!MESHES.includes(extname(p).toLowerCase())) {
    throw new Error(`Unsupported input "${p}". Supported: ${MESHES.join(", ")}`);
  }
  return p;
}

async function toolSlice(a = {}) {
  const memWrap = applyMemoryDefaults(a);
  a = memWrap.args;
  const input = locateInput(a);
  const machinePath = resolveMachine(a.machine);
  const machine = flattenProfile(machinePath);
  const limits = machineLimits(machine);
  const mat = resolveMaterial(a);
  const processRes = resolveProcess(machinePath, a.quality || "standard");

  const filA = { ...a };
  if (!filA.filament && !filA.filaments && mat) filA.filament = mat.filament;
  const filamentPaths = resolveFilaments(filA, machine);

  const bounds = meshBounds(input);
  const fit = checkFit(machine, bounds);
  const angle = supportAngleArg(a);
  let analysis = null;
  try { analysis = analyzeMesh(input, angle); } catch { analysis = null; }

  // --- orientation ---------------------------------------------------------
  const orientArg = a.orient === undefined ? "auto" : a.orient;
  const orientOff = orientArg === false || /^(false|no|off|never|0)$/i.test(String(orientArg).trim());
  const orientOn = orientArg === true || /^(true|always|yes|on|1)$/i.test(String(orientArg).trim());
  let useOrient = false;
  let orientNote = "";
  const fitsLimits = (o) => o.size[0] <= limits.w + 0.01 && o.size[1] <= limits.d + 0.01 && o.size[2] <= limits.h + 0.01;
  const bestOther = analysis ? analysis.orientations.filter((o) => o.mode !== 0 && fitsLimits(o))
    .sort((x, y) => x.overhang - y.overhang || y.contact - x.contact)[0] : null;

  if (orientOn) {
    useOrient = true;
    orientNote = "Ориентация: включена принудительно (--orient).";
  } else if (!orientOff && analysis && bestOther) {
    const id = analysis.asIs;
    if (fit && fit.over.length && !fitsLimits(id)) {
      useOrient = true;
      orientNote = `Модель не влезает как есть — авто-поворот; после поворота ${bestOther.size.map((v) => v.toFixed(1)).join(" x ")} мм.`;
    } else if (id.overhang > 80 && bestOther.overhang < id.overhang * 0.35) {
      useOrient = true;
      orientNote = `Авто-поворот: свесы ${id.overhang.toFixed(1)} → ${bestOther.overhang.toFixed(1)} мм² (${bestOther.label}).`;
    }
  }

  if (fit && fit.over.length && !useOrient && !a.allowOversize) {
    const why = fit.over.join(", ");
    const hint = fit.fitsRotated
      ? " Модель влезает, если повернуть её на 90° вокруг Z — поверни в слайсере/меше и повтори."
      : " Уменьши масштаб или разрежь модель на части.";
    return text(
      `Модель не помещается в область печати ${machine.name}.\n` +
      `Габарит: ${fit.size.map((v) => v.toFixed(1)).join(" x ")} мм; область: ${fit.w} x ${fit.d} x ${fit.h} мм.\n` +
      `Превышение: ${why}.${hint}\n` +
      `Если уверен — повтори с allowOversize: true.`, true);
  }

  // --- supports + brim ----------------------------------------------------
  // Pass the actual rotated orientation object, not a boolean: the decision
  // functions read its overhang/contact/footprint.
  const chosenOrient = useOrient ? (bestOther || (analysis ? analysis.best : null)) : null;
  const sup = supportDecision(a, analysis, mat, chosenOrient);
  const brim = brimDecision(a, analysis, mat, chosenOrient);
  const notes = [...sup.notes, ...brim.notes];
  if (orientNote) notes.unshift(orientNote);
  if (memWrap.used.length) notes.push(`Из памяти: ${memWrap.used.join(", ")}.`);
  if (!analysis) notes.push("Геометрический анализ недоступен — решения по поддержкам и бриму без анализа свесов.");
  if (sup.enabled && mat && mat.key === "tpu") notes.push("TPU: поддержки плохо отделяются — по возможности печатай без них.");
  if (sup.enabled && sup.auto && analysis) notes.push("Поддержки выбраны автоматически; если свесы — часть дизайна, поставь supports:\"none\".");

  const processProfile = buildProcessOverrides(flattenProfile(processRes.path), a, { mat, supports: sup, brim });
  const filaments = filamentPaths.map((p) => flattenProfile(p));
  // Multi-material without a purge/prime tower smears the previous colour over
  // the part, so it is forced on; a single STL can still only take one colour.
  if (filaments.length > 1) {
    processProfile.enable_prime_tower = "1";
    notes.push(`Материалов: ${filaments.length}; чистящая башня включена автоматически.`);
    if (extname(input).toLowerCase() !== ".3mf") {
      notes.push(`${extname(input)} — один объект: весь стол печатается первым материалом. Для multi-color нужен 3MF с несколькими объектами (см. flash_pack).`);
    }
  }
  if (filaments.length > maxFilaments(machine)) {
    return text(`Машина ${basename(machinePath, ".json")} принимает ${maxFilaments(machine)} материала(ов), запрошено ${filaments.length}.`, true);
  }
  // These settings live in the filament profile in Flash Studio; process-only
  // overrides are ignored because the filament profile is loaded afterwards.
  if (a.closeFanLayers !== undefined) {
    const n = String(Number(a.closeFanLayers));
    filaments.forEach((f) => { f.close_fan_the_first_x_layers = [n]; });
  }
  const nozzleTemp = a.nozzleTemp ?? (mat ? mat.nozzle : undefined);
  const bedTemp = a.bedTemp ?? (mat ? mat.bed : undefined);
  if (nozzleTemp !== undefined) {
    const n = String(Number(nozzleTemp));
    filaments.forEach((f) => {
      f.nozzle_temperature = [n];
      f.nozzle_temperature_initial_layer = [n];
    });
  }
  if (bedTemp !== undefined) {
    const n = String(Number(bedTemp));
    filaments.forEach((f) => {
      f.hot_plate_temp = [n];
      f.hot_plate_temp_initial_layer = [n];
    });
  }
  if (a.color) {
    const hex = parseColor(a.color);
    filaments.forEach((f) => {
      f.default_filament_colour = [hex];
      f.filament_colour = [hex];
      f.filament_colors = [hex];
    });
  }
  if (a.colors !== undefined) {
    if (!Array.isArray(a.colors) || !a.colors.length) {
      throw new Error("colors must be a non-empty array of colour names or #RRGGBB values.");
    }
    if (a.colors.length > filaments.length) {
      throw new Error(`colors has ${a.colors.length} entries but only ${filaments.length} filament profile(s) resolved.`);
    }
    a.colors.forEach((c, i) => {
      const hex = parseColor(c);
      filaments[i].default_filament_colour = [hex];
      filaments[i].filament_colour = [hex];
      filaments[i].filament_colors = [hex];
    });
  }

  const dir = mkdtempSync(join(tmpdir(), "flash-slice-"));
  const tMachine = join(dir, "machine.json");
  const tProcess = join(dir, "process.json");
  const tFilaments = filamentPaths.map((_, i) => join(dir, `filament${i}.json`));
  // Flattened copies lose the vendor metadata the CLI uses to classify a file
  // ("from": "system", "instantiation": "true"). Several bundled profiles
  // (all Guider 2s processes) ship without it and are rejected as
  // "from unsupported", so mark every written copy as an instanced profile.
  const instantiable = (j, type) => ({ ...j, type: j.type || type, from: "system", instantiation: "true" });
  writeFileSync(tMachine, JSON.stringify(instantiable(machine, "machine"), null, 2));
  writeFileSync(tProcess, JSON.stringify(instantiable(processProfile, "process"), null, 2));
  filaments.forEach((f, i) => writeFileSync(tFilaments[i], JSON.stringify(instantiable(f, "filament"), null, 2)));

  const bedType = a.bedType || mat?.plate || "High Temp Plate";
  const orientFlags = useOrient ? ["--orient", "1"] : [];
  const sliceArgs = (mesh) => [
    "--load-settings", `${tMachine};${tProcess}`,
    "--load-filaments", tFilaments.join(";"),
    "--curr-bed-type", bedType,
    ...orientFlags,
    "--ensure-on-bed",
    "--slice", "0",
    "--outputdir", dir,
    mesh,
  ];
  let r = await run(SLICER, sliceArgs(input), { timeoutMs: 900000 });
  let produced = readdirSync(dir).filter((f) => /\.(gcode|gx)$/i.test(f));
  let fallbackNote = "";
  let fallbackErr = "";

  // Newer Bambu/Orca 3MF projects carry a format version the bundled CLI
  // refuses ("File Version 2.5.0.66 not supported by current cli version").
  // The mesh itself is readable, so export the parsed triangles to STL and
  // slice that instead of failing the job.
  if (!produced.length && extname(input).toLowerCase() === ".3mf") {
    const flat = triangles3mf(input);
    if (flat && flat.length) {
      const stl = join(dir, "extracted.stl");
      writeStl(flat, stl);
      const again = await run(SLICER, sliceArgs(stl), { timeoutMs: 900000 });
      fallbackErr = again.err || again.out || "";
      const produced2 = readdirSync(dir).filter((f) => /\.(gcode|gx)$/i.test(f));
      if (produced2.length) {
        r = again;
        produced = produced2;
        fallbackNote = "3MF не принят CLI (версия формата) — нарезан извлечённый меш. Многообъектные проекты могут быть совмещены.";
      }
    }
  }

  if (!produced.length) {
    const first = (r.err || r.out || "").slice(-2500);
    const extra = fallbackErr ? `\n--- после извлечения меша из 3MF ---\n${fallbackErr.slice(-2500)}` : "";
    return text(`Slicing produced no G-code (exit ${r.code}).\n${first}${extra}`, true);
  }
  if (fallbackNote) notes.unshift(fallbackNote);
  const outArg = a.out ? (isAbsolute(a.out) ? a.out : resolve(process.cwd(), a.out)) : undefined;
  const out = outArg || resolve(process.cwd(), basename(input, extname(input)) + ".gcode");
  mkdirSync(dirname(out), { recursive: true });
  try {
    renameSync(join(dir, produced[0]), out);
  } catch {
    // tmpdir and the output path may be on different volumes (EXDEV on POSIX).
    copyFileSync(join(dir, produced[0]), out);
    try { unlinkSync(join(dir, produced[0])); } catch {}
  }

  const s = parseSummary(out);
  const applied = appliedSettings(out);

  // --- verification: did the slicer keep what we asked for? ---------------
  const warnings = [];
  const want = (key, value) => {
    if (value === undefined || value === null) return;
    const got = applied[key];
    if (got === undefined) return;
    if (String(got).replace(/\s+/g, "") !== String(value).replace(/\s+/g, "")) {
      warnings.push(`Slicer изменил ${key}: запрошено ${value}, в G-code ${got}.`);
    }
  };
  want("enable_support", sup.enabled ? "1" : "0");
  if (sup.enabled) {
    want("support_type", sup.type === "tree" ? "tree(auto)" : "normal(auto)");
    want("support_style", sup.style);
    want("support_threshold_angle", String(sup.angle));
  }
  want("brim_type", brim.type);
  if (brim.width !== undefined) want("brim_width", String(Number(brim.width)));
  if (a.raft === true || typeof a.raft === "number") want("raft_layers", processProfile.raft_layers);
  if (sup.enabled && !s.supportG) warnings.push("Поддержки включены, но в G-code нет поддержек — возможно, свесов нет или они заблокированы.");
  const residualOverhang = analysis ? (useOrient ? (bestOther || analysis.best).overhang : analysis.asIs.overhang) : null;
  if (!sup.enabled && residualOverhang !== null && residualOverhang > 80) {
    warnings.push(`Поддержки выключены, но анализ видит свесы ${residualOverhang.toFixed(0)} мм² — проверь preview.`);
  }
  if (analysis && analysis.asIs.overhang === 0 && (a.supports === "tree" || a.supports === "normal")) {
    warnings.push("Поддержки запрошены вручную, но свесов > порога не найдено — они могут быть не нужны.");
  }
  if (mat?.key === "petg") {
    warnings.push("PETG: сушить 65 °C 4–6 ч при треске/нитях; стол 80 °C, тонкий слой клеевого карандаша на PEI; не снимать горячим.");
  }
  if (mat && (mat.key === "abs" || mat.key === "asa")) {
    warnings.push(`${mat.label}: нужна закрытая камера без сквозняков, иначе расслоение; стол 100 °C + клей.`);
  }
  if (mat?.key === "tpu") {
    warnings.push("TPU: 20–30 мм/с, минимальный ретракт, прямой путь филамента без сильного натяжения.");
  }
  if (a.brim === "ears") warnings.push("brim:\"ears\" без нарисованных точек работает как обычный брим; для «мышиных ушек» нужен GUI.");

  // Independent audit of the file that was actually produced: fan on the first
  // layer, supports that were asked for but never generated, colours that never
  // change tool, a brim that runs past the plate edge.
  let audit = null;
  try {
    audit = auditGcode(out, { bed: limits.w, maxFilaments: maxFilaments(machine) });
    for (const w of audit.warnings) {
      if (!warnings.some((t) => t.slice(0, 40) === w.slice(0, 40))) warnings.push(w);
    }
    for (const n of audit.notes) notes.push(n);
  } catch (e) {
    warnings.push(`Аудит G-code не выполнен: ${e.message}`);
  }

  const memLine = recordSliceMemory(memWrap, {
    machineKey: memWrap.machineKey,
    machine: basename(machinePath, ".json"),
    family: machineFamily(machine),
    limits,
    nozzle: nozzleOf(machine),
    maxFilaments: maxFilaments(machine),
    mesh: input,
    out,
    material: mat?.label || s.filamentType,
    quality: a.quality || "standard",
    seconds: timeToSeconds(s.time),
    time: s.time,
    grams: Number(s.filamentG) || 0,
    volume: analysis ? analysis.volume / 1000 : null,
    layers: s.layers,
    infill: s.infill,
    supports: sup.enabled ? sup.type : "none",
    brim: { no_brim: "none", auto_brim: "auto", outer_only: "outer", brim_ears: "ears" }[brim.type] || brim.type,
    orient: useOrient,
    warnings,
    chosen: memWrap.chosen,
  });

  const sizeLine = analysis
    ? `${analysis.asIs.size.map((v) => v.toFixed(1)).join(" x ")} мм; объём ${(analysis.volume / 1000).toFixed(1)} см³`
    : fit ? `${fit.size.map((v) => v.toFixed(1)).join(" x ")} мм` : "";
  const overhangPct = analysis && analysis.area > 0 ? (analysis.asIs.overhang / analysis.area) * 100 : 0;

  return text([
    `Sliced -> ${out}  (${s.sizeKb} KB)`,
    `Machine:  ${basename(machinePath, ".json")}`,
    `Process:  ${basename(processRes.path, ".json")}${processRes.substituted ? "  (нет точного качества — взята ближайшая высота слоя)" : ""}`,
    `Filament: ${filamentPaths.map((p) => basename(p, ".json")).join(" + ")} (${s.filamentType || "?"})${mat ? `  [material ${mat.label}]` : ""}`,
    `Plate:    ${bedType}`,
    sizeLine ? `Model:    ${sizeLine}${fit ? ` (область ${fit.w} x ${fit.d} x ${fit.h})` : ""}` : "",
    analysis ? `Analysis: свесы >${analysis.angle}° ${analysis.asIs.overhang.toFixed(1)} мм² (${overhangPct.toFixed(1)}% площади)${useOrient ? ` → ${analysis.best.overhang.toFixed(1)} мм² после поворота` : ""}, контакт со столом ${(useOrient ? analysis.best : analysis.asIs).contact.toFixed(1)} мм²` : "",
    s.time ? `Time:     ${s.time}` : "",
    s.layers ? `Layers:   ${s.layers}` : "",
    s.filamentMm ? `Filament: ${s.filamentMm} mm (${s.filamentMl} cm3${s.filamentG && s.filamentG !== "0.00" ? `, ${s.filamentG} g` : ""})` : "",
    s.infill ? `Infill:   ${s.infill}` : "",
    s.nozzle ? `Nozzle:   ${s.nozzle}C` : "",
    s.bed ? `Bed:      ${s.bed}C` : "",
    sup.enabled
      ? `Supports: ${sup.type}${sup.auto ? "(auto)" : ""}/${sup.style}, ${sup.angle}°, gap ${processProfile.support_top_z_distance} мм${s.supportG ? `, ~${s.supportG} g` : ""}`
      : `Supports: none${analysis ? ` (свесы ${analysis.asIs.overhang.toFixed(1)} мм²)` : ""}`,
    brim.type !== "auto_brim" || s.brimG
      ? `Brim:     ${brim.type}${brim.width !== undefined ? ` ${brim.width} мм` : ""}${s.brimG ? `, ~${s.brimG} g` : ""}`
      : "",
    memLine || "",
    audit ? `Audit:    слоёв ${audit.facts.layers}, обдув с слоя ${audit.facts.fanFirstOnLayer ?? "не включался"}, сегментов поддержки ${audit.facts.supportSegments}, смен инструмента ${audit.facts.toolSwitches}, пятно ${audit.facts.footprint ? `${audit.facts.footprint.minX.toFixed(0)}..${audit.facts.footprint.maxX.toFixed(0)} x ${audit.facts.footprint.minY.toFixed(0)}..${audit.facts.footprint.maxY.toFixed(0)}` : "?"}` : "",
    a.color ? `Color:    ${parseColor(a.color)}  (G-code metadata — load this filament into the IFS slot)` : "",
    a.fuzzySkin && a.fuzzySkin !== "none" ? `Fuzzy:    ${a.fuzzySkin}` : "",
    notes.length ? "Notes:\n" + notes.map((n) => "  - " + n).join("\n") : "",
    warnings.length ? "Warnings:\n" + warnings.map((w) => "  - " + w).join("\n") : "",
  ].filter(Boolean).join("\n"));
}

async function toolInfo(a = {}) {
  if (!a.file) throw new Error("Provide `file` (path to a .gcode).");
  const p = resolve(process.cwd(), a.file);
  if (!existsSync(p)) throw new Error(`No such file: ${p}`);
  const s = parseSummary(p);
  const head = readFileSync(p, "utf8").slice(0, 30000);
  const machineModel = (head.match(/;\s*printer_model = (.*)/i) || [])[1]?.trim() || "";
  const ap = appliedSettings(p);
  let audit = "";
  if (a.check) {
    // The machine named in the file decides the bed size and the spool count,
    // so the audit checks the file against the printer it claims to be for.
    let bed = 220, spools = 4;
    try {
      const mp = resolveMachine(machineModel || a.machine);
      const lj = flattenProfile(mp);
      const l = machineLimits(lj);
      bed = l.w;
      spools = maxFilaments(lj);
    } catch { /* unknown model in the header: keep the AD5X defaults */ }
    audit = "\n" + auditText(auditGcode(p, { bed, maxFilaments: spools }));
  }
  return text([
    `File:    ${p}`,
    machineModel ? `Printer: ${machineModel}` : "",
    s.time ? `Time:    ${s.time}` : "",
    s.layers ? `Layers:  ${s.layers}` : "",
    s.filamentMm ? `Filament: ${s.filamentMm} mm (${s.filamentMl} cm3)` : "",
    s.filamentG && s.filamentG !== "0.00" ? `Weight:  ${s.filamentG} g` : "",
    s.supportG ? `Supports: ~${s.supportG} g (${ap.support_type || "?"}/${ap.support_style || "?"}, ${ap.support_threshold_angle || "?"}°)` : "Supports: none",
    s.brimG || ap.brim_type ? `Brim:    ${ap.brim_type || "?"}${ap.brim_width ? ` ${ap.brim_width} mm` : ""}${s.brimG ? `, ~${s.brimG} g` : ""}` : "",
    ap.spiral_mode === "1" ? "Mode:    vase (spiral)" : "",
    s.infill ? `Infill:  ${s.infill}` : "",
    s.nozzle ? `Nozzle:  ${s.nozzle}C` : "",
    s.bed ? `Bed:     ${s.bed}C` : "",
    `Size:    ${s.sizeKb} KB`,
    audit,
  ].filter(Boolean).join("\n"));
}

async function toolAnalyze(a = {}) {
  const input = locateInput(a);
  const machinePath = resolveMachine(a.machine);
  const machine = flattenProfile(machinePath);
  const lim = machineLimits(machine);
  const angle = a.angle !== undefined ? Number(a.angle) : 30;
  if (!Number.isFinite(angle) || angle < 0 || angle > 89) {
    throw new Error(`angle must be 0..89, got "${a.angle}"`);
  }
  const an = analyzeMesh(input, angle);
  if (!an) {
    const b = meshBounds(input);
    if (!b) return text(`Не удалось разобрать геометрию ${input}; проверь файл или сохрани модель в STL.`, true);
    const fit = checkFit(machine, b);
    return text([
      `Model:    ${input}`,
      `Size:     ${b.size.map((v) => v.toFixed(1)).join(" x ")} мм`,
      `Volume:   габаритный анализ недоступен для этого формата`,
      fit ? `Fit:      ${fit.over.length ? "НЕ влезает: " + fit.over.join(", ") : "влезает"} (область ${fit.w} x ${fit.d} x ${fit.h})` : "",
      `Совет:    для анализа свесов сохрани модель в STL и повтори.`,
    ].filter(Boolean).join("\n"));
  }

  const asIs = an.asIs;
  const sorted = [...an.orientations].sort((a2, b2) =>
    a2.overhang - b2.overhang || b2.contact - a2.contact || a2.height - b2.height);
  const minXY = Math.max(1, Math.min(asIs.footprintBox[0], asIs.footprintBox[1]));
  const contactPct = asIs.footprint > 0 ? (asIs.contact / asIs.footprint) * 100 : 0;
  const overPct = an.area > 0 ? (asIs.overhang / an.area) * 100 : 0;
  const fits = (o) => o.size[0] <= lim.w + 0.01 && o.size[1] <= lim.d + 0.01 && o.size[2] <= lim.h + 0.01;
  const bestFit = sorted.find(fits) || null;

  const tips = [];
  const best = sorted[0];
  if (best.mode !== 0 && best.overhang < asIs.overhang * 0.6 && fits(best)) {
    tips.push(`Повернуть ${best.label}: свесы ${asIs.overhang.toFixed(0)} → ${best.overhang.toFixed(0)} мм². Проверь, какая сторона ляжет на стол.`);
  }
  if (asIs.overhang > 40) {
    tips.push(`Как есть: нужны поддержки tree(auto)/organic, порог ${angle}°; для PETG gap 0.26 мм, для PLA 0.18 мм.`);
  } else {
    tips.push(`Свесов >${angle}° почти нет (${asIs.overhang.toFixed(1)} мм²) — поддержки не нужны.`);
  }
  if (contactPct < 15 || asIs.contact < 200) {
    tips.push(`Малое пятно контакта (${asIs.contact.toFixed(0)} мм², ${contactPct.toFixed(0)}% габарита) — внешний брим 8–10 мм, gap 0.1.`);
  }
  if (asIs.height / minXY > 4) {
    tips.push(`Высокая и узкая деталь (${(asIs.height / minXY).toFixed(1)}:1) — брим обязателен, для ABS/ASA добавь raft.`);
  }
  if (!fits(asIs) && !bestFit) {
    tips.push(`Ни одна ориентация не влезает в ${lim.w}×${lim.d}×${lim.h} — уменьши масштаб или разрежь модель.`);
  } else if (!fits(asIs) && bestFit) {
    tips.push(`Как есть не влезает; лучше всего ${bestFit.label}: ${bestFit.size.map((v) => v.toFixed(1)).join(" x ")} мм.`);
  }
  if (a.material && MATERIALS[String(a.material).toLowerCase()]) {
    const m = MATERIALS[String(a.material).toLowerCase()];
    tips.push(`Материал ${m.label}: сопло ${m.nozzle} °C, стол ${m.bed} °C, support gap ${m.supportGap} мм.`);
  }

  return text([
    `Model:    ${input}`,
    `Mesh:     ${an.triangles} треугольников, площадь ${(an.area / 100).toFixed(1)} см²`,
    `Size:     ${asIs.size.map((v) => v.toFixed(1)).join(" x ")} мм (область ${lim.w} x ${lim.d} x ${lim.h})`,
    `Volume:   ${(an.volume / 1000).toFixed(2)} см³ (100% заполнение)`,
    `Contact:  ${asIs.contact.toFixed(1)} мм² — ${contactPct.toFixed(0)}% габаритного пятна (${asIs.contactBox.map((v) => v.toFixed(1)).join(" x ")} мм)`,
    `Overhang: ${asIs.overhang.toFixed(1)} мм² >${angle}° — ${overPct.toFixed(1)}% поверхности`,
    "",
    "Orientations (свесы / контакт / высота):",
    ...sorted.map((o) =>
      `  ${o.mode === 0 ? "*" : " "} ${o.label.padEnd(7)} ${o.overhang.toFixed(1).padStart(9)} мм²  ${o.contact.toFixed(0).padStart(7)} мм²  h=${o.height.toFixed(1)}${fits(o) ? "" : "  (не влезает)"}`),
    "",
    "Recommendations:",
    ...tips.map((t) => "  - " + t),
  ].join("\n"));
}


async function toolProfiles(a = {}) {
  const summary = {};
  const filters = a.filter ? String(a.filter).toLowerCase() : null;
  // Only concrete variants have a printable area; the plain "Flashforge AD5X"
  // entries are nozzle-selection stubs the CLI cannot slice with.
  const machines = allMachines()
    .filter((x) => Array.isArray(x.json.printable_area) && x.json.printable_area.length && Number(x.json.printable_height) > 0)
    .map((x) => {
      const l = machineLimits(x.json);
      return `${x.file.replace(/\.json$/i, "")}  [${Math.round(l.w)}x${Math.round(l.d)}x${Math.round(l.h)}]`;
    });
  summary.machine = filters ? machines.filter((n) => n.toLowerCase().includes(filters)) : machines;
  for (const kind of ["process", "filament"]) {
    const dir = join(PROFILES, kind);
    const files = listJson(dir).filter((f) => !f.startsWith("fdm_"));
    let list = files.map((f) => f.replace(/\.json$/i, ""));
    if (filters) list = list.filter((n) => n.toLowerCase().includes(filters));
    summary[kind] = list;
  }
  const total = summary.machine.length + summary.process.length + summary.filament.length;
  return text([
    `Machines (${summary.machine.length}):`,
    ...summary.machine.slice(0, 80).map((x) => `  ${x}`),
    `Processes (${summary.process.length}):`,
    ...summary.process.slice(0, 120).map((x) => `  ${x}`),
    `Filaments (${summary.filament.length}):`,
    ...summary.filament.slice(0, 200).map((x) => `  ${x}`),
    total > 400 ? "(truncated — use filter= to narrow)" : "",
  ].filter(Boolean).join("\n"));
}
// ------------------------------------------------------- memory (learning)
// Local, opt-out store of what the agent has learned: preferred machine and
// material, per-printer habits, explicit overrides, mistakes worth avoiding.
// It lives outside the repo and never leaves the machine.

const MEMORY_MAX_PRINTS = 200;
const LEARNABLE_OVERRIDES = [
  "supportAngle", "supportTopZDistance", "supportBottomZDistance",
  "supportObjectXyDistance", "brimWidth", "brimGap", "firstLayerSpeed",
];

// Structural facts the vendor profiles do not carry (temps live in filament
// profiles, max temperatures are not machine settings).
const FAMILY_SPECS = {
  ad5x: { enclosure: false, features: ["CoreXY", "Klipper", "flexible PEI"] },
  adventurer5m: { enclosure: false, features: ["direct drive"] },
  adventurer5mpro: { enclosure: true, features: ["enclosed", "air filter"] },
  adventurera5: { enclosure: false, features: [] },
  adventurer3: { enclosure: true, features: ["enclosed", "small bed"] },
  creator5: { enclosure: false, features: ["4 independent hotends"] },
  creator5pro: { enclosure: true, features: ["4 independent hotends", "enclosed"] },
  guider2s: { enclosure: true, features: ["enclosed"] },
  guider3ultra: { enclosure: true, features: ["2 hotends", "tall chamber"] },
  guider4: { enclosure: false, features: ["IFS", "HF hotend option"] },
  guider4pro: { enclosure: true, features: ["IFS", "HF hotend option", "enclosed"] },
};

function memoryEnabled() {
  return String(process.env.FLASHFORGE_MCP_NO_MEMORY || "") !== "1";
}

function memoryPath() {
  const home = process.env.FLASHFORGE_MCP_HOME
    ? resolve(process.env.FLASHFORGE_MCP_HOME)
    : join(homedir(), ".flashforge-mcp");
  return join(home, "memory.json");
}

function emptyMemory() {
  return {
    version: 2,
    createdAt: new Date().toISOString(),
    updatedAt: null,
    profile: {
      defaultMachine: null, defaultMaterial: null, quality: null,
      supports: null, brim: null, bedType: null, infill: null,
      temps: {}, notes: [],
    },
    printers: {},
    materials: {},
    prints: [],
    corrections: [],
  };
}

function normalizeMemory(raw) {
  const base = emptyMemory();
  if (!raw || typeof raw !== "object") return base;
  const prof = { ...base.profile, ...(raw.profile || {}) };
  if (!prof.temps || typeof prof.temps !== "object") prof.temps = {};
  if (!Array.isArray(prof.notes)) prof.notes = [];
  return {
    ...base,
    ...raw,
    version: 2,
    profile: prof,
    printers: raw.printers && typeof raw.printers === "object" ? raw.printers : {},
    materials: raw.materials && typeof raw.materials === "object" ? raw.materials : {},
    prints: Array.isArray(raw.prints) ? raw.prints.filter(Boolean).slice(-MEMORY_MAX_PRINTS) : [],
    corrections: Array.isArray(raw.corrections) ? raw.corrections : [],
  };
}

let MEM_CACHE = null;
function loadMemory() {
  if (MEM_CACHE) return MEM_CACHE;
  try {
    MEM_CACHE = normalizeMemory(JSON.parse(readFileSync(memoryPath(), "utf8")));
  } catch {
    MEM_CACHE = emptyMemory();
  }
  return MEM_CACHE;
}

function saveMemory(m) {
  m.updatedAt = new Date().toISOString();
  MEM_CACHE = m;
  if (!memoryEnabled()) return;
  try {
    mkdirSync(dirname(memoryPath()), { recursive: true });
    const tmp = memoryPath() + ".tmp";
    writeFileSync(tmp, JSON.stringify(m, null, 2));
    renameSync(tmp, memoryPath());
  } catch (e) {
    log("memory: cannot save:", e?.message || e);
  }
}

function bump(counts, key) {
  if (key === undefined || key === null || key === "") return;
  counts[key] = (counts[key] || 0) + 1;
}

// The most frequent value, but only once it is really a habit.
function dominant(counts, min = 2, share = 0.6) {
  const entries = Object.entries(counts || {}).filter(([, n]) => Number(n) > 0);
  if (!entries.length) return null;
  entries.sort((a, b) => Number(b[1]) - Number(a[1]));
  const total = entries.reduce((s, [, n]) => s + Number(n), 0);
  const [value, n] = entries[0];
  if (Number(n) < min || Number(n) / total < share) return null;
  return value;
}

function coerceValue(v) {
  if (typeof v === "number" || typeof v === "boolean") return v;
  const s = String(v).trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === "true") return true;
  if (s === "false") return false;
  return s;
}

function timeToSeconds(s) {
  if (!s) return 0;
  let t = 0;
  const h = /(\d+)\s*h/i.exec(s); if (h) t += Number(h[1]) * 3600;
  const m = /(\d+)\s*m(?!s)/i.exec(s); if (m) t += Number(m[1]) * 60;
  const sec = /(\d+)\s*s/i.exec(s); if (sec) t += Number(sec[1]);
  return t;
}

function humanSeconds(sec) {
  const s = Math.round(Number(sec) || 0);
  if (s <= 0) return "—";
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

function materialCounts(prints, machineKey) {
  const c = {};
  for (const p of prints || []) {
    if (machineKey && p.machine !== machineKey) continue;
    const k = p.material ? String(p.material).toLowerCase() : null;
    if (k) bump(c, k);
  }
  return c;
}

// Effective defaults for a machine/material, combining explicit settings the
// user made via flash_memory with habits learned from slicing.
function memoryDefaults(m, machineKey, materialKey) {
  const prof = m.profile || {};
  const printer = machineKey ? m.printers[machineKey] : null;
  const settings = printer?.settings || {};
  const overrides = {};
  for (const f of LEARNABLE_OVERRIDES) {
    const v = dominant(settings.overrides?.[f], 2, 0.6);
    if (v !== null) overrides[f] = coerceValue(v);
  }
  const mat = materialKey ? m.materials[String(materialKey).toUpperCase()] : null;
  const profTemps = materialKey && prof.temps
    ? (prof.temps[String(materialKey).toLowerCase()] || prof.temps[String(materialKey).toUpperCase()] || {})
    : {};
  const learnedTemp = (seen) => {
    const v = dominant(seen, 3, 0.6);
    return v === null ? null : Number(v);
  };
  const infill = prof.infill !== null && prof.infill !== undefined
    ? prof.infill
    : (dominant(settings.infill, 2, 0.6) !== null ? Number(dominant(settings.infill, 2, 0.6)) : null);
  return {
    machine: prof.defaultMachine || null,
    material: prof.defaultMaterial || dominant(materialCounts(m.prints, machineKey), 2, 0.6),
    quality: prof.quality || dominant(settings.quality, 2, 0.6),
    supports: prof.supports || dominant(settings.supports, 2, 0.6),
    brim: prof.brim || dominant(settings.brim, 2, 0.6),
    infill,
    bedType: prof.bedType || null,
    nozzleTemp: profTemps.nozzle ?? (mat ? learnedTemp(mat.nozzleSeen) : null),
    bedTemp: profTemps.bed ?? (mat ? learnedTemp(mat.bedSeen) : null),
    overrides,
  };
}

function isOmitted(a, key) {
  return a[key] === undefined || a[key] === null || a[key] === "";
}

// Fill omitted arguments from memory. Explicit arguments always win; the list
// of applied values is returned so the caller can state it in the summary.
function applyMemoryDefaults(a) {
  const original = { ...a };
  const out = { args: { ...a }, used: [], memory: null, machineKey: null, chosen: original };
  if (!memoryEnabled()) return out;
  const m = loadMemory();
  out.memory = m;

  if (isOmitted(a, "machine") && m.profile.defaultMachine) {
    out.args.machine = m.profile.defaultMachine;
    out.used.push(`machine=${m.profile.defaultMachine}`);
  }
  try {
    out.machineKey = basename(resolveMachine(out.args.machine), ".json");
  } catch {
    out.machineKey = null;
  }

  if (isOmitted(a, "material")) {
    const learned = memoryDefaults(m, out.machineKey, null).material;
    if (learned) {
      out.args.material = learned;
      out.used.push(`material=${learned}`);
    }
  }
  const matKey = out.args.material ? String(out.args.material).toLowerCase() : null;
  const defs = memoryDefaults(m, out.machineKey, matKey);

  if (isOmitted(a, "quality") && defs.quality) {
    out.args.quality = defs.quality;
    out.used.push(`quality=${defs.quality}`);
  }
  if (isOmitted(a, "supports") && defs.supports) {
    out.args.supports = coerceValue(defs.supports);
    out.used.push(`supports=${defs.supports}`);
  }
  if (isOmitted(a, "brim") && defs.brim) {
    out.args.brim = defs.brim;
    out.used.push(`brim=${defs.brim}`);
  }
  if (isOmitted(a, "infill") && defs.infill !== null) {
    out.args.infill = defs.infill;
    out.used.push(`infill=${defs.infill}`);
  }
  if (isOmitted(a, "bedType") && defs.bedType) {
    out.args.bedType = defs.bedType;
    out.used.push(`bedType=${defs.bedType}`);
  }
  if (isOmitted(a, "nozzleTemp") && defs.nozzleTemp) {
    out.args.nozzleTemp = defs.nozzleTemp;
    out.used.push(`nozzleTemp=${defs.nozzleTemp}`);
  }
  if (isOmitted(a, "bedTemp") && defs.bedTemp) {
    out.args.bedTemp = defs.bedTemp;
    out.used.push(`bedTemp=${defs.bedTemp}`);
  }
  for (const [field, value] of Object.entries(defs.overrides)) {
    if (isOmitted(a, field)) {
      out.args[field] = value;
      out.used.push(`${field}=${value}`);
    }
  }
  return out;
}

// Append a successful slice to memory. Only explicitly chosen settings feed
// the preference counters, otherwise memory-applied values would reinforce
// themselves forever.
function recordSliceMemory(memWrap, ctx) {
  if (!memoryEnabled() || !memWrap?.memory) return "";
  try {
    const m = memWrap.memory;
    const now = new Date().toISOString();
    const key = ctx.machineKey || ctx.machine;
    const p = m.printers[key] || (m.printers[key] = {
      machine: ctx.machine, family: ctx.family, limits: ctx.limits,
      nozzle: ctx.nozzle, maxFilaments: ctx.maxFilaments,
      firstSeen: now, lastUsed: now, slices: 0, seconds: 0, grams: 0,
      materials: {}, settings: { quality: {}, supports: {}, brim: {}, orient: {}, infill: {}, overrides: {} },
      notes: [],
    });
    p.machine = ctx.machine;
    p.family = ctx.family;
    p.limits = ctx.limits;
    p.nozzle = ctx.nozzle;
    p.maxFilaments = ctx.maxFilaments;
    p.lastUsed = now;
    p.slices = Number(p.slices || 0) + 1;
    p.seconds = Number(p.seconds || 0) + (ctx.seconds || 0);
    p.grams = Number(p.grams || 0) + (ctx.grams || 0);
    p.avgSeconds = Math.round(p.seconds / p.slices);

    const matLabel = String(ctx.material || "UNKNOWN").toUpperCase();
    const pm = p.materials[matLabel] || (p.materials[matLabel] = { slices: 0, grams: 0, seconds: 0, lastUsed: now });
    pm.slices += 1;
    pm.grams = Number(pm.grams || 0) + (ctx.grams || 0);
    pm.seconds = Number(pm.seconds || 0) + (ctx.seconds || 0);
    pm.lastUsed = now;

    const mat = m.materials[matLabel] || (m.materials[matLabel] = {
      label: matLabel, slices: 0, grams: 0, seconds: 0, lastUsed: now,
      nozzleSeen: {}, bedSeen: {}, notes: [],
    });
    mat.slices = Number(mat.slices || 0) + 1;
    mat.grams = Number(mat.grams || 0) + (ctx.grams || 0);
    mat.seconds = Number(mat.seconds || 0) + (ctx.seconds || 0);
    mat.lastUsed = now;

    const ch = ctx.chosen || {};
    if (ch.quality) bump(p.settings.quality, ch.quality);
    if (ch.supports !== undefined) bump(p.settings.supports, String(ch.supports));
    if (ch.brim) bump(p.settings.brim, ch.brim);
    if (ch.infill !== undefined) bump(p.settings.infill, String(ch.infill));
    if (ch.nozzleTemp !== undefined) bump(mat.nozzleSeen, String(ch.nozzleTemp));
    if (ch.bedTemp !== undefined) bump(mat.bedSeen, String(ch.bedTemp));
    if (ch.orient !== undefined) bump(p.settings.orient, String(Boolean(ch.orient)));
    for (const f of LEARNABLE_OVERRIDES) {
      if (ch[f] !== undefined) {
        p.settings.overrides[f] = p.settings.overrides[f] || {};
        bump(p.settings.overrides[f], String(ch[f]));
      }
    }

    m.prints.push({
      id: (m.prints[m.prints.length - 1]?.id || 0) + 1,
      at: now,
      mesh: basename(ctx.mesh),
      path: ctx.mesh,
      out: ctx.out,
      machine: key,
      machineName: ctx.machine,
      material: matLabel,
      quality: ctx.quality || null,
      seconds: ctx.seconds || 0,
      time: ctx.time || "",
      grams: ctx.grams || 0,
      volume: ctx.volume || null,
      layers: ctx.layers || null,
      infill: ctx.infill || null,
      supports: ctx.supports,
      brim: ctx.brim,
      orient: !!ctx.orient,
      warnings: (ctx.warnings || []).slice(0, 5),
      outcome: null,
      rating: null,
      notes: [],
    });
    if (m.prints.length > MEMORY_MAX_PRINTS) m.prints = m.prints.slice(-MEMORY_MAX_PRINTS);

    saveMemory(m);
    return `Memory: ${key} ×${p.slices}, ${matLabel} ×${mat.slices} (всего печатей: ${m.prints.length}).`;
  } catch (e) {
    log("memory: record failed:", e?.message || e);
    return "";
  }
}

function memoryStatusText(m) {
  const lines = [];
  lines.push(`Store: ${memoryPath()}`);
  if (!memoryEnabled()) lines.push("Disabled by FLASHFORGE_MCP_NO_MEMORY=1 (reading still works).");
  const pref = m.profile || {};
  const prefLines = [];
  for (const k of ["defaultMachine", "defaultMaterial", "quality", "supports", "brim", "bedType", "infill"]) {
    if (pref[k] !== null && pref[k] !== undefined && pref[k] !== "") prefLines.push(`${k}=${pref[k]}`);
  }
  if (pref.temps && Object.keys(pref.temps).length) prefLines.push("temps=" + JSON.stringify(pref.temps));
  lines.push("", "Preferences:", prefLines.length ? "  " + prefLines.join("  ") : "  (not set — learned from slicing)");
  if (pref.notes?.length) lines.push("  notes: " + pref.notes.join(" | "));

  const printers = Object.entries(m.printers || {});
  lines.push("", `Printers (${printers.length}):`);
  if (!printers.length) lines.push("  (nothing learned yet)");
  for (const [key, p] of printers) {
    const mats = Object.entries(p.materials || {})
      .sort((a, b) => b[1].slices - a[1].slices).slice(0, 4)
      .map(([k, v]) => `${k}×${v.slices}`).join(", ");
    lines.push(`  ${key}: ${p.slices} нарезок, ${humanSeconds(p.seconds)}, ${Math.round(p.grams || 0)} г${mats ? ` · ${mats}` : ""}${p.lastUsed ? ` · последняя ${String(p.lastUsed).slice(0, 10)}` : ""}`);
    const learned = [];
    for (const f of ["quality", "supports", "brim", "infill"]) {
      const d = dominant(p.settings?.[f], 2, 0.6);
      if (d) learned.push(`${f}=${d}`);
    }
    for (const f of LEARNABLE_OVERRIDES) {
      const d = dominant(p.settings?.overrides?.[f], 2, 0.6);
      if (d) learned.push(`${f}=${d}`);
    }
    if (learned.length) lines.push(`    learned: ${learned.join(", ")}`);
    if (p.notes?.length) lines.push(`    notes: ${p.notes.join(" | ")}`);
  }

  const materials = Object.entries(m.materials || {});
  if (materials.length) {
    lines.push("", `Materials (${materials.length}):`);
    for (const [k, mt] of materials) {
      const temps = [];
      const nz = dominant(mt.nozzleSeen, 3, 0.6);
      const bd = dominant(mt.bedSeen, 3, 0.6);
      if (nz) temps.push(`nozzle ${nz} °C`);
      if (bd) temps.push(`bed ${bd} °C`);
      lines.push(`  ${k}: ${mt.slices} печатей, ${Math.round(mt.grams || 0)} г${temps.length ? ` · ${temps.join(", ")}` : ""}`);
      if (mt.notes?.length) lines.push(`    notes: ${mt.notes.join(" | ")}`);
    }
  }

  const prints = (m.prints || []).slice(-8).reverse();
  lines.push("", `Recent prints (${m.prints?.length || 0} total):`);
  if (!prints.length) lines.push("  (none)");
  for (const p of prints) {
    const mark = p.outcome === "failed" ? "✗" : p.outcome === "success" ? "✓" : "·";
    lines.push(`  ${mark} ${String(p.at).slice(0, 10)} ${basename(p.mesh || "?")} → ${p.machineName || p.machine}, ${p.material}${p.quality ? `/${p.quality}` : ""}, ${p.time || humanSeconds(p.seconds)}, ${p.grams ? Number(p.grams).toFixed(1) + " г" : "?"}`);
    if (p.notes?.length) lines.push(`      ${p.notes.join(" | ")}`);
  }

  const corr = (m.corrections || []).slice(-5);
  if (corr.length) {
    lines.push("", "Recent corrections:");
    for (const c of corr) lines.push(`  ${String(c.at).slice(0, 10)} ${c.machine}: ${c.field}=${c.value}${c.note ? ` (${c.note})` : ""}`);
  }
  return lines.join("\n");
}

function setByPath(obj, path, value) {
  const parts = String(path).split(".").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error("Empty preference path.");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof cur[parts[i]] !== "object" || cur[parts[i]] === null) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

async function toolMemory(a = {}) {
  const action = String(a.action || "status").toLowerCase();
  const m = loadMemory();
  if (!memoryEnabled() && !["status", "get", "export"].includes(action)) {
    throw new Error("Memory is disabled (FLASHFORGE_MCP_NO_MEMORY=1).");
  }

  if (action === "status") return text(memoryStatusText(m));

  if (action === "get") {
    if (!a.section) return text(JSON.stringify(m, null, 2));
    const sec = String(a.section).toLowerCase();
    if (sec === "all") return text(JSON.stringify(m, null, 2));
    if (!(sec in m)) throw new Error(`No section "${a.section}". Sections: ${Object.keys(m).join(", ")}.`);
    return text(JSON.stringify(m[sec], null, 2));
  }

  if (action === "set") {
    const changed = [];
    if (a.path) {
      const path = String(a.path);
      if (!/^profile\./.test(path)) {
        throw new Error('Use path "profile.<key>" or "profile.temps.<material>.<nozzle|bed>".');
      }
      setByPath(m, path, coerceValue(a.value));
      changed.push(`${path}=${JSON.stringify(a.value)}`);
    }
    if (a.values && typeof a.values === "object") {
      for (const [k, v] of Object.entries(a.values)) {
        setByPath(m, "profile." + k, v);
        changed.push(`profile.${k}=${JSON.stringify(v)}`);
      }
    }
    if (!changed.length) throw new Error("Provide `path` + `value`, or `values` object.");
    saveMemory(m);
    return text(`Сохранено: ${changed.join(", ")}.\n\n${memoryStatusText(m)}`);
  }

  if (action === "learn") {
    const now = new Date().toISOString();
    const notes = a.notes === undefined ? [] : (Array.isArray(a.notes) ? a.notes : [a.notes]).map(String).filter(Boolean);
    let target = null;
    const targets = [];
    if (a.machine) {
      let path = null;
      try { path = resolveMachine(a.machine); } catch {}
      const machine = path ? flattenProfile(path) : null;
      const key = path ? basename(path, ".json") : String(a.machine);
      const p = m.printers[key] || (m.printers[key] = {
        machine: key, family: machine ? machineFamily(machine) : null,
        limits: machine ? machineLimits(machine) : null,
        nozzle: machine ? nozzleOf(machine) : null,
        maxFilaments: machine ? maxFilaments(machine) : null,
        firstSeen: now, lastUsed: null, slices: 0, seconds: 0, grams: 0,
        materials: {}, settings: { quality: {}, supports: {}, brim: {}, orient: {}, infill: {}, overrides: {} },
        notes: [],
      });
      target = p;
      targets.push(p);
    }
    if (a.material) {
      const key = String(a.material).toUpperCase();
      const mat = m.materials[key] || (m.materials[key] = {
        label: key, slices: 0, grams: 0, seconds: 0, lastUsed: null,
        nozzleSeen: {}, bedSeen: {}, notes: [],
      });
      target = mat;
      targets.push(mat);
    }
    const dest = targets.length ? targets : [m.profile];
    for (const d of dest) {
      for (const n of notes) {
        if (!Array.isArray(d.notes)) d.notes = [];
        if (!d.notes.includes(n)) d.notes.push(n);
        while (d.notes.length > 40) d.notes.shift();
      }
    }
    if (!targets.length && !notes.length) throw new Error("Nothing to learn: pass machine, material and/or notes.");
    saveMemory(m);
    return text([
      targets.length ? `Записано: ${targets.map((t) => t.machine || t.label || t.name).join(", ")}.` : "",
      notes.length ? `Заметки: ${notes.join(" | ")}` : "",
      "",
      memoryStatusText(m),
    ].filter(Boolean).join("\n"));
  }

  if (action === "feedback") {
    const list = m.prints || [];
    if (!list.length) throw new Error("No prints recorded yet — slice something first.");
    let idx = list.length - 1;
    if (a.print !== undefined && a.print !== null && a.print !== "last") {
      const q = String(a.print);
      if (/^\d+$/.test(q)) {
        idx = Math.max(0, Math.min(list.length - 1, Number(q) - 1));
      } else {
        let found = -1;
        for (let i = list.length - 1; i >= 0; i--) {
          if (String(list[i].out || "").includes(q) || String(list[i].mesh || "").includes(q)) { found = i; break; }
        }
        if (found < 0) throw new Error(`No recorded print matching "${q}".`);
        idx = found;
      }
    }
    const pr = list[idx];
    if (a.outcome !== undefined) {
      const outcome = String(a.outcome).toLowerCase();
      if (!["success", "failed", "partial"].includes(outcome)) {
        throw new Error('outcome must be success|failed|partial.');
      }
      pr.outcome = outcome;
    }
    if (a.rating !== undefined) {
      const r = Number(a.rating);
      if (!Number.isFinite(r) || r < 1 || r > 5) throw new Error("rating must be 1..5.");
      pr.rating = r;
    }
    const notes = a.notes === undefined ? [] : (Array.isArray(a.notes) ? a.notes : [a.notes]).map(String).filter(Boolean);
    if (!Array.isArray(pr.notes)) pr.notes = [];
    for (const n of notes) if (!pr.notes.includes(n)) pr.notes.push(n);

    const applied = [];
    const corr = a.corrections && typeof a.corrections === "object" ? a.corrections : {};
    for (const [field, value] of Object.entries(corr)) {
      m.corrections.push({
        at: new Date().toISOString(), machine: pr.machine, material: pr.material,
        field, value, note: a.note || notes.join("; "),
      });
      const p = m.printers[pr.machine];
      if (p && LEARNABLE_OVERRIDES.includes(field)) {
        p.settings.overrides[field] = p.settings.overrides[field] || {};
        p.settings.overrides[field][String(value)] = (p.settings.overrides[field][String(value)] || 0) + 3;
      }
      applied.push(`${field}=${value}`);
    }
    if (pr.outcome === "failed" && notes.length) {
      const p = m.printers[pr.machine];
      if (p) {
        p.notes = p.notes || [];
        for (const n of notes) if (!p.notes.includes(n)) p.notes.push(n);
        while (p.notes.length > 40) p.notes.shift();
      }
    }
    saveMemory(m);
    return text([
      `Print #${pr.id || idx + 1}: ${basename(pr.mesh || "?")} → ${pr.machineName || pr.machine}, ${pr.material}.`,
      pr.outcome ? `Outcome: ${pr.outcome}${pr.rating ? `, rating ${pr.rating}/5` : ""}.` : "",
      applied.length ? `Corrections learned: ${applied.join(", ")}.` : "",
      notes.length ? `Notes: ${notes.join(" | ")}` : "",
      "",
      memoryStatusText(m),
    ].filter(Boolean).join("\n"));
  }

  if (action === "forget") {
    const section = String(a.section || "").toLowerCase();
    if (section === "all" || section === "everything") {
      if (!a.confirm) throw new Error("Clearing everything needs confirm: true.");
      MEM_CACHE = emptyMemory();
      saveMemory(MEM_CACHE);
      return text("Память полностью очищена.");
    }
    if (["printer", "printers"].includes(section)) {
      if (a.key) delete m.printers[a.key];
      else m.printers = {};
    } else if (["material", "materials"].includes(section)) {
      if (a.key) delete m.materials[String(a.key).toUpperCase()];
      else m.materials = {};
    } else if (["print", "prints"].includes(section)) {
      if (a.key) m.prints = m.prints.filter((p) => String(p.id) !== String(a.key));
      else m.prints = [];
    } else if (["correction", "corrections"].includes(section)) {
      if (a.key) m.corrections = m.corrections.filter((c) => String(c.field) !== String(a.key));
      else m.corrections = [];
    } else if (section === "profile" || section === "preferences") {
      m.profile = emptyMemory().profile;
    } else {
      throw new Error('section must be all|printer|material|prints|corrections|profile.');
    }
    saveMemory(m);
    return text(`Удалено: ${section}${a.key ? ` "${a.key}"` : ""}.\n\n${memoryStatusText(m)}`);
  }

  if (action === "export") {
    const dest = a.file
      ? (isAbsolute(a.file) ? a.file : resolve(process.cwd(), a.file))
      : join(dirname(memoryPath()), "memory-export.json");
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, JSON.stringify(m, null, 2));
    return text(`Экспортировано в ${dest} (${Object.keys(m.printers).length} принтеров, ${m.prints.length} печатей).`);
  }

  if (action === "import") {
    if (!a.file) throw new Error("Provide `file` to import.");
    const src = isAbsolute(a.file) ? a.file : resolve(process.cwd(), a.file);
    if (!existsSync(src)) throw new Error(`No such file: ${src}`);
    const imported = normalizeMemory(JSON.parse(readFileSync(src, "utf8")));
    MEM_CACHE = imported;
    saveMemory(imported);
    return text(`Импортировано из ${src}.\n\n${memoryStatusText(imported)}`);
  }

  throw new Error(`Unknown action "${action}". Use status|get|set|learn|feedback|forget|export|import.`);
}

async function toolPrinter(a = {}) {
  const m = loadMemory();
  const concrete = allMachines().filter((x) =>
    Array.isArray(x.json.printable_area) && x.json.printable_area.length &&
    Number(x.json.printable_height) > 0);

  if (!a.machine) {
    const rows = concrete.map(({ file, json }) => {
      const l = machineLimits(json);
      const key = file.replace(/\.json$/i, "");
      const p = m.printers[key];
      const vol = `${Math.round(l.w)}x${Math.round(l.d)}x${Math.round(l.h)}`;
      return `  ${key.padEnd(40)} ${vol.padEnd(14)} ${p ? `${p.slices} нарезок, ${Math.round(p.grams || 0)} г` : "—"}`;
    });
    return text([
      `Printers (${rows.length}) — build volume, learned usage:`,
      ...rows,
      "",
      "Pass machine=<name> for full specs, compatible profiles and history.",
    ].join("\n"));
  }

  const path = resolveMachine(a.machine);
  const machine = flattenProfile(path);
  const key = basename(path, ".json");
  const lim = machineLimits(machine);
  const fam = familyKey(machine.printer_model || machine.name || key);
  const spec = FAMILY_SPECS[fam] || {};
  const nozzle = nozzleOf(machine);
  const nd = machine.nozzle_diameter;
  const needs = Array.isArray(nd) ? nd.length : (nd ? 1 : 0);
  const procDir = join(PROFILES, "process");
  const filDir = join(PROFILES, "filament");
  const machineName = String(machine.name || "").toLowerCase();
  const procs = [];
  for (const f of listJson(procDir).filter((x) => !x.startsWith("fdm_"))) {
    try {
      const j = flattenProfile(join(procDir, f));
      const cp = Array.isArray(j.compatible_printers) ? j.compatible_printers.map((x) => String(x).toLowerCase()) : [];
      if (cp.includes(machineName)) procs.push(f.replace(/\.json$/i, ""));
    } catch {}
  }
  const fils = [];
  for (const f of listJson(filDir).filter((x) => !x.startsWith("fdm_"))) {
    const cp = filamentCompat(join(filDir, f));
    if (cp && cp.map((x) => x.toLowerCase()).includes(machineName)) fils.push(f);
  }
  const bases = [...new Set(fils.map(filamentBase))].sort((x, y) => x.localeCompare(y));
  let maxNoz = 0, maxBed = 0;
  for (const f of fils) {
    try {
      const j = flattenProfile(join(filDir, f));
      const nz = [].concat(j.nozzle_temperature || []).map(Number).filter((n) => n > 0);
      const bd = [].concat(j.hot_plate_temp || []).map(Number).filter((n) => n > 0);
      if (nz.length) maxNoz = Math.max(maxNoz, ...nz);
      if (bd.length) maxBed = Math.max(maxBed, ...bd);
    } catch {}
  }
  const p = m.printers[key];
  const lines = [
    `Printer:   ${machine.name || key}`,
    `Family:    ${fam}${spec.enclosure === true ? " · enclosed" : spec.enclosure === false ? " · open frame" : ""}`,
    `Build:     ${Math.round(lim.w)} x ${Math.round(lim.d)} x ${Math.round(lim.h)} мм`,
    `Nozzle:    ${nozzle} мм${needs > 1 ? ` × ${needs} hotends` : ""}; layer ${machine.min_layer_height || "?"}–${machine.max_layer_height || "?"} мм`,
    `Multi:     ${maxFilaments(machine)} filament(s) — ${String(machine.single_extruder_multi_material) === "1" ? "IFS/AMS-style box" : needs > 1 ? "independent hotends" : "single material"}`,
    spec.features?.length ? `Features:  ${spec.features.join(", ")}` : "",
    maxNoz ? `Filament envelope: nozzle up to ${maxNoz} °C, bed up to ${maxBed} °C (from installed profiles)` : "",
    "",
    `Processes (${procs.length}):`,
    ...procs.slice(0, 12).map((x) => `  ${x}`),
    procs.length > 12 ? `  … ${procs.length - 12} more` : "",
    "",
    `Filaments (${bases.length} base materials):`,
    ...bases.slice(0, 40).map((x) => `  ${x}`),
    bases.length > 40 ? `  … ${bases.length - 40} more` : "",
    "",
    p
      ? `Learned:   ${p.slices} нарезок, ${humanSeconds(p.seconds)}, ${Math.round(p.grams || 0)} г; ` +
        `materials ${Object.entries(p.materials || {}).sort((x, y) => y[1].slices - x[1].slices).map(([k, v]) => `${k}×${v.slices}`).join(", ") || "—"}` +
        `${p.lastUsed ? `; last used ${String(p.lastUsed).slice(0, 10)}` : ""}`
      : "Learned:   no slices yet",
    p?.notes?.length ? `Notes:     ${p.notes.join(" | ")}` : "",
  ];
  return text(lines.filter(Boolean).join("\n"));
}

async function toolAdvise(a = {}) {
  const input = locateInput(a);
  const memWrap = applyMemoryDefaults(a);
  const args = memWrap.args;
  const m = loadMemory();
  const machinePath = resolveMachine(args.machine);
  const machine = flattenProfile(machinePath);
  const key = basename(machinePath, ".json");
  const lim = machineLimits(machine);
  const family = machineFamily(machine);
  const matKey = String(args.material || "pla").toLowerCase();
  const mat = MATERIALS[matKey] ? { key: matKey, ...MATERIALS[matKey] } : null;
  if (!mat) {
    throw new Error(`material must be one of ${Object.keys(MATERIALS).join(", ")}, got "${args.material}"`);
  }
  const angle = supportAngleArg(args);

  let an = null;
  try { an = analyzeMesh(input, angle); } catch { an = null; }
  const bounds = meshBounds(input);
  const fit = checkFit(machine, bounds);
  if (fit && fit.over.length && !a.allowOversize) {
    return text([
      `Модель не помещается в ${key}: ${fit.size.map((v) => v.toFixed(1)).join(" x ")} мм при области ${fit.w} x ${fit.d} x ${fit.h} мм.`,
      `Превышение: ${fit.over.join(", ")}.`,
      fit.fitsRotated ? "Помогает поворот на 90° вокруг Z — поверни меш." : "Нужно уменьшить масштаб или разрезать модель.",
    ].join("\n"), true);
  }

  // Orientation: only recommend when it clearly pays off.
  const fitsLimits = (o) => o.size[0] <= lim.w + 0.01 && o.size[1] <= lim.d + 0.01 && o.size[2] <= lim.h + 0.01;
  let rotate = null;
  if (an) {
    const options = an.orientations.filter((o) => o.mode !== 0 && fitsLimits(o))
      .sort((x, y) => x.overhang - y.overhang || y.contact - x.contact);
    const best = options[0];
    const asIsFits = fitsLimits(an.asIs);
    if (!asIsFits && best) rotate = best;
    else if (asIsFits && best && an.asIs.overhang > 80 && best.overhang < an.asIs.overhang * 0.35) rotate = best;
  }

  const sup = supportDecision(args, an, mat, rotate);
  const brim = brimDecision(args, an, mat, rotate);
  const brimKey = { no_brim: "none", auto_brim: "auto", outer_only: "outer", brim_ears: "ears" }[brim.type] || brim.type;
  const contact = an ? (rotate || an.asIs).contact : fit?.size?.[0] || 0;
  const residual = an ? (rotate || an.asIs).overhang : null;

  const risks = [];
  if (mat?.key === "petg") risks.push("PETG гигроскопичен: сушить 65 °C 4–6 ч при треске; стол 80 °C + тонкий клей; не снимать горячим.");
  if (mat && ["abs", "asa"].includes(mat.key)) {
    risks.push(`${mat.label}: нужна закрытая камера без сквозняков; стол 100 °C + клей; обдув минимальный.`);
    if ((FAMILY_SPECS[family] || {}).enclosure === false) risks.push(`${family}: камера не закрыта — ${mat.label} может расслоиться.`);
  }
  if (mat?.key === "tpu") risks.push("TPU: 20–30 мм/с, минимальный ретракт, без сильного натяжения прутка.");
  if (an && an.asIs.height / Math.max(1, Math.min(an.asIs.footprintBox[0], an.asIs.footprintBox[1])) > 6) {
    risks.push("Очень высокая и узкая деталь — брим и скорость первого слоя решают.");
  }
  if (residual !== null && residual > 80 && !sup.enabled) risks.push(`Свесы ${residual.toFixed(0)} мм² без поддержек — проверь preview.`);
  if (!an) risks.push("Геометрия не разобрана — решения по поддержкам/бриму без анализа свесов.");

  // Similar past prints: same machine, volume within 30 %.
  const vol = an ? an.volume / 1000 : null;
  const similar = (m.prints || []).filter((p) =>
    p.machine === key && (!vol || !p.volume || Math.abs(p.volume - vol) / vol < 0.3) && p.outcome !== "failed"
  ).slice(-3).reverse();

  const learned = [];
  const pref = m.profile || {};
  for (const [k, v] of Object.entries({
    machine: pref.defaultMachine, material: pref.defaultMaterial,
    quality: pref.quality, supports: pref.supports, brim: pref.brim, infill: pref.infill,
  })) {
    if (v !== null && v !== undefined && v !== "") learned.push(`${k}=${v}`);
  }
  const p = m.printers[key];
  if (p) {
    for (const f of ["quality", "supports", "brim"]) {
      const d = dominant(p.settings?.[f], 2, 0.6);
      if (d) learned.push(`${f}=${d}`);
    }
    for (const f of LEARNABLE_OVERRIDES) {
      const d = dominant(p.settings?.overrides?.[f], 2, 0.6);
      if (d) learned.push(`${f}=${d}`);
    }
    if (p.notes?.length) learned.push(...p.notes.map((n) => `note: ${n}`));
  }
  const matNote = mat ? m.materials[mat.label] : null;
  if (matNote?.notes?.length) learned.push(...matNote.notes.map((n) => `note: ${n}`));
  const recentCorr = (m.corrections || []).filter((c) => c.machine === key).slice(-3);

  // Plate budget: one part almost never fills a bed, and an empty bed is wasted
  // machine time — advise the companion parts that fit next to it.
  const padSide = (brim.width ?? 0) + (brim.gap ?? 0);
  const pose = rotate || an?.asIs;
  const fpW = pose ? (pose.footprintBox?.[0] ?? pose.size?.[0] ?? 0) + 2 * padSide : 0;
  const fpD = pose ? (pose.footprintBox?.[1] ?? pose.size?.[1] ?? 0) + 2 * padSide : 0;
  const fillPct = fpW && fpD ? (100 * fpW * fpD) / (lim.w * lim.d) : 0;
  const capacity = fpW && fpD ? Math.floor((lim.w * lim.d) / (fpW * fpD)) : 0;

  const call = { stl: a.stl, machine: key, material: matKey };
  if (args.quality) call.quality = args.quality;
  call.orient = rotate ? "auto" : false;
  call.supports = sup.enabled ? sup.type : "none";
  if (sup.enabled) {
    call.supportAngle = sup.angle;
    if (args.supportStyle) call.supportStyle = args.supportStyle;
    if (args.supportTopZDistance !== undefined) call.supportTopZDistance = Number(args.supportTopZDistance);
  }
  call.brim = brimKey;
  if (brim.width !== undefined) call.brimWidth = Number(brim.width);
  if (brim.gap !== undefined) call.brimGap = Number(brim.gap);
  if (args.infill !== undefined) call.infill = Number(args.infill);
  if (args.nozzleTemp !== undefined) call.nozzleTemp = Number(args.nozzleTemp);
  if (args.bedTemp !== undefined) call.bedTemp = Number(args.bedTemp);

  const lines = [
    `Plan: ${basename(input)}`,
    `Machine:     ${key} (${Math.round(lim.w)} x ${Math.round(lim.d)} x ${Math.round(lim.h)} мм)`,
    `Material:    ${mat ? `${mat.label} ${args.nozzleTemp ?? mat.nozzle}/${args.bedTemp ?? mat.bed} °C` : "profile default"}`,
    args.quality ? `Quality:     ${args.quality}` : "",
    an ? `Geometry:    ${an.asIs.size.map((v) => v.toFixed(1)).join(" x ")} мм, ${(an.volume / 1000).toFixed(1)} см³; контакт ${contact.toFixed(0)} мм²; свесы >${angle}° ${residual?.toFixed(1)} мм²` : "",
    an ? `Orientation: ${rotate ? `повернуть ${rotate.label} (свесы ${an.asIs.overhang.toFixed(0)} → ${rotate.overhang.toFixed(0)} мм²)` : "оставить как есть"}` : "",
    `Supports:    ${sup.enabled ? `${sup.type}/${sup.style}, ${sup.angle}°, gap ${args.supportTopZDistance ?? (mat ? mat.supportGap : 0.2)} мм` : "none"}`,
    `Brim:        ${brimKey}${brim.width !== undefined ? ` ${brim.width} мм` : ""}`,
    fpW && fpD
      ? `Plate:       ${fpW.toFixed(0)} x ${fpD.toFixed(0)} мм с бримом — ${fillPct.toFixed(0)}% стола ${capacity > 1 ? `(вместимость ~${capacity} таких изделий)` : ""}`
      : "",
    !a.material
      ? "Уточни материал: он взят из памяти/по умолчанию. Спроси, каким пластиком печатаем, — от него зависят температуры, обдув, адгезия и support gap."
      : "",
    capacity > 1 ? `На столе остаётся место: предложи попутные модели через flash_pack {"meshes":["${basename(input)}"],"brim":${brim.width ?? 5}}.` : "",
    risks.length ? "Risks:\n" + risks.map((r) => "  - " + r).join("\n") : "",
    learned.length ? "From memory:\n" + learned.map((r) => "  - " + r).join("\n") : "From memory:\n  - (пока пусто — первая нарезка станет началом профиля)",
    recentCorr.length ? "Past corrections:\n" + recentCorr.map((c) => `  - ${c.field}=${c.value}${c.note ? ` (${c.note})` : ""}`).join("\n") : "",
    similar.length ? "Similar prints:\n" + similar.map((s) => `  - ${s.at.slice(0, 10)} ${basename(s.mesh || "?")}: ${s.time || humanSeconds(s.seconds)}, ${s.grams ? Number(s.grams).toFixed(1) + " г" : "?"}, supports ${s.supports}${s.outcome ? `, ${s.outcome}` : ""}`).join("\n") : "",
    "",
    "Suggested call:",
    `  flash_slice ${JSON.stringify(call)}`,
  ];
  return text(lines.filter(Boolean).join("\n"));
}

// ------------------------------------------------------------------- tools

const TOOLS = [
  {
    name: "flash_profiles",
    description:
      "List the Flashforge machine/process/filament profiles bundled with the installed Flash Studio. " +
      "Use to discover valid `machine`, `quality` (via process names) and `filament` arguments for flash_slice. " +
      "Optionally pass `filter` (substring, case-insensitive) to narrow the list, e.g. \"AD5X\" or \"PETG\".",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string", description: "Narrow machine/process/filament lists, e.g. \"AD5X\"." },
      },
    },
  },
  {
    name: "flash_slice",
    description:
      "Slice an STL/3MF/OBJ with the installed Flash Studio CLI and return a print summary. Works for the whole " +
      "bundled Flashforge line (AD5X, Adventurer 3/5M/A5, Creator 5 (Pro), Guider 2s/3 Ultra/4 (Pro), HF variants); " +
      "defaults to the AD5X 0.4 nozzle (220x220x220, 4-spool IFS). Profiles are flattened (inherits merged), which " +
      "fixes the silent 60 mm/s generic speeds the CLI otherwise falls back to. Geometry is analyzed to choose " +
      "orientation, supports and brim; newer 3MF containers the CLI rejects are re-sliced from the extracted mesh. " +
      "quality: fine (smallest layer), standard (closest to 0.20 mm), draft (largest). Models that do not fit are " +
       "rejected unless allowOversize=true. Pass up to 4 names in `filaments` for multi-color jobs (a prime " +
       "tower is forced on; per-object extruder assignment needs a multi-object 3MF — see flash_pack). " +
       "Every produced file is audited before the summary comes back: fan on the first layer, supports that " +
       "never appeared, colours with no tool change, layout outside the plate. Deliverable is a .gcode file.",
    inputSchema: {
      type: "object",
      properties: {
        stl: { type: "string", description: "Mesh path (.stl/.3mf/.obj), relative to the current directory." },
        out: { type: "string", description: "Output .gcode path, relative to the current directory. Defaults to <mesh name>.gcode" },
        machine: { type: "string", description: "Machine profile name, e.g. \"AD5X 0.4 nozzle\". Defaults to \"Flashforge AD5X 0.4 nozzle\" (220x220x220)." },
        quality: { type: "string", enum: ["fine", "standard", "draft"], default: "standard" },
        material: { type: "string", enum: ["pla", "petg", "abs", "asa", "tpu"], description: "Material preset: picks the AD5X filament profile and safe nozzle/bed temperatures (pla 215/60, petg 250/80, abs/asa 260/100, tpu 225/45). Overridden by explicit `filament`, `nozzleTemp`, `bedTemp`." },
        filament: { type: "string", description: "Filament profile name (partial match allowed). AD5X variants are auto-picked for the nozzle. Defaults to PLA Basic, or the profile from `material`." },
        filaments: { type: "array", items: { type: "string" }, maxItems: 4, description: "Up to 4 filament names for a multi-color AD5X job (IFS). Overrides `filament`; needs a multi-part 3MF." },
        color: { type: "string", description: "Filament colour for the G-code metadata: a name (orange, red, yellow, green, blue, cyan, purple, pink, black, white, grey, brown) or #RRGGBB. NOTE: the physical colour comes from the filament loaded in the IFS slot." },
        colors: { type: "array", items: { type: "string" }, maxItems: 4, description: "Per-filament colours for a multi-material job, in `filaments` order. Overrides `color`; names or #RRGGBB." },
        bedType: { type: "string", description: "Bed type for the CLI. Defaults to \"High Temp Plate\"." },
        orient: { type: ["boolean", "string"], default: "auto", description: "\"auto\" (default): rotate only when it clearly removes overhangs or makes the model fit; true/\"always\": pass --orient; false: keep the mesh as-is." },
        supports: { type: ["string", "number"], default: "auto", description: "\"auto\" (default) enables tree supports only when the analyzed overhang is real; \"none\"; \"tree\"; \"normal\"; or a number = tree angle, e.g. 25." },
        supportAngle: { type: "number", default: 30, description: "Overhang threshold in degrees from vertical (smaller = more supports)." },
        supportStyle: { type: "string", description: "tree: organic|tree_slim|tree_hybrid; normal: grid|snug. Defaults to organic/grid." },
        supportOnBuildPlateOnly: { type: "boolean", description: "Only let supports start on the build plate (no support-on-model)." },
        supportTopZDistance: { type: "number", description: "Gap between support and part, mm. Defaults to 0.26 for PETG, 0.18 for PLA." },
        supportBottomZDistance: { type: "number" },
        supportObjectXyDistance: { type: "number", description: "Horizontal clearance between support and model, mm (0.3-0.6)." },
        supportBasePattern: { type: "string", description: "Support base pattern: rectilinear|grid|honeycomb|lightning etc." },
        supportBasePatternSpacing: { type: "number" },
        supportInterfaceTopLayers: { type: "number", description: "Dense interface layers under the overhang (2-3)." },
        supportInterfaceBottomLayers: { type: "number" },
        supportInterfacePattern: { type: "string", description: "auto|grid|rectilinear|concentric." },
        supportInterfaceSpacing: { type: "number" },
        infill: { type: "number", minimum: 0, maximum: 100, description: "Sparse infill density percent, e.g. 15. Omit to keep the profile default." },
        brim: { type: "string", enum: ["auto", "none", "outer", "ears"], default: "auto", description: "\"auto\" adds an outer brim for tall/narrow parts or tiny contact; \"none\"; \"outer\" = outer_only; \"ears\" without painted points behaves like a plain brim." },
        brimWidth: { type: "number", description: "Brim width in mm (e.g. 10 for a wide adhesion skirt)." },
        brimGap: { type: "number", description: "Gap between brim and model in mm; 0 = maximum adhesion." },
        raft: { type: ["boolean", "number"], description: "true = 3 raft layers, or an explicit layer count. For ABS/ASA warping." },
        firstLayerSpeed: { type: "number", description: "First layer speed in mm/s (slower = better adhesion)." },
        closeFanLayers: { type: "number", description: "Keep the part cooling fan off for the first N layers." },
        nozzleTemp: { type: "number", description: "Override nozzle temperature (°C) for both first and later layers — useful for non-brand filament." },
        bedTemp: { type: "number", description: "Override bed temperature (°C) for both first and later layers." },
        fuzzySkin: { type: "string", enum: ["none", "external", "all"], default: "none", description: "Roughen the walls for a matte/boucle look." },
        fuzzySkinThickness: { type: "number", default: 0.3 },
        fuzzySkinPointDistance: { type: "number", default: 0.8 },
        allowOversize: { type: "boolean", default: false, description: "Slice even if the mesh exceeds the machine build volume (e.g. after scaling in the slicer)." },
      },
      required: ["stl"],
    },
  },
  {
    name: "flash_analyze",
    description:
      "Analyze an STL/OBJ/3MF before slicing: bounding box, volume, bed-contact area, overhang area above an angle, " +
      "and the same metrics for five axis-aligned re-orientations. Returns concrete advice: rotate, supports " +
      "(tree/normal + angle), brim width, and whether the part fits the selected machine (default AD5X, 220x220x220). " +
      "3MF is parsed when its container is readable; otherwise only bounds are reported.",
    inputSchema: {
      type: "object",
      properties: {
        stl: { type: "string", description: "Mesh path (.stl/.3mf/.obj), relative to the current directory." },
        angle: { type: "number", default: 30, description: "Overhang threshold in degrees from vertical." },
        machine: { type: "string", description: "Machine profile name. Defaults to the AD5X 0.4 nozzle." },
        material: { type: "string", enum: ["pla", "petg", "abs", "asa", "tpu"], description: "Optional: include recommended temps and support gap." },
      },
      required: ["stl"],
    },
  },
  {
    name: "flash_pack",
    description:
      "Plan a plate of several parts before slicing: measures every mesh, adds the brim border to each footprint " +
      "(a brim eats bed area exactly like the part), packs the bed with 90° rotation allowed and returns concrete " +
      "centres in G-code coordinates (measured from the bed corner), plus how full the plate is and how many more " +
      "parts of that size would fit. Use it whenever the user mentions several models, copies, a batch, or asks " +
      "\"what else fits on the plate\". If the set does not fit, it reports what does and suggests a uniform scale, " +
      "a smaller brim, or a second plate. With `out` it also writes a multi-object .3MF (one object per part) that " +
      "flash_slice can slice as one job and that carries per-object material assignment for multi-color work.",
    inputSchema: {
      type: "object",
      properties: {
        meshes: { type: "array", items: { type: "string" }, description: "Mesh paths (.stl/.3mf/.obj)." },
        items: { type: "array", description: "Richer form: [{mesh, count, name, scale}]. count repeats the part.", items: { type: "object", properties: { mesh: { type: "string" }, count: { type: "number" }, name: { type: "string" }, scale: { type: "number" } } } },
        machine: { type: "string", description: "Machine profile name. Defaults to the AD5X 0.4 nozzle." },
        brim: { type: "number", description: "Brim width in mm — added around every part, because brims overlap each other." },
        brimGap: { type: "number", description: "Brim-to-object gap in mm; 0 means the brim touches the part and widens the footprint." },
        gap: { type: "number", default: 5, description: "Clearance between the brim borders of neighbouring parts, mm." },
        margin: { type: "number", default: 3, description: "Keep-away from the plate edge (clips), mm." },
        rotate: { type: "boolean", default: true, description: "Allow 90° rotation of individual parts." },
        out: { type: "string", description: "Write a multi-object .3MF with this layout to the given path." },
      },
    },
  },
  {
    name: "flash_info",
    description: "Parse an existing .gcode and report: printer model, estimated time, layers, filament used (mm / cm3 / g), support/brim material, infill, nozzle/bed temps, vase mode, file size. With check:true it also audits the file independently — fan on the first layer, supports requested but absent, colours without a tool change, prime tower off, layout outside the plate, truncated tail.",
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "Path to a .gcode file, relative to the current directory." },
        check: { type: "boolean", default: false, description: "Run the G-code audit and print every warning." },
      },
      required: ["file"],
    },
  },
  {
    name: "flash_printer",
    description:
      "Inspect a printer the way the agent should before advising: build volume, nozzle, layer range, multi-material " +
      "capacity, enclosed or open frame, every compatible process and filament profile, the temperature envelope " +
      "from the installed filament profiles, plus everything previously learned about this machine (slices, " +
      "materials, habits, notes). Omit `machine` to list the installed lineup with learned usage.",
    inputSchema: {
      type: "object",
      properties: {
        machine: { type: "string", description: "Machine name or family, e.g. \"AD5X\", \"Creator 5\", \"Guider4 HF\". Omit to list all." },
      },
    },
  },
  {
    name: "flash_memory",
    description:
      "Local, opt-out memory of the user's printing preferences and history. Status shows learned defaults, " +
      "per-printer habits, materials, recent prints and corrections. `set` stores an explicit preference " +
      "(defaultMachine, defaultMaterial, quality, supports, brim, infill, temps). `learn` attaches free-form " +
      "facts to a printer or material. `feedback` marks a print success/failed/partial, adds notes and records " +
      "corrections (e.g. supportTopZDistance=0.3 after supports fused) that later advise calls use. " +
      "`forget` removes entries; `export`/`import` move the profile between machines. Stored at " +
      "~/.flashforge-mcp/memory.json; disable with FLASHFORGE_MCP_NO_MEMORY=1.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["status", "get", "set", "learn", "feedback", "forget", "export", "import"], default: "status" },
        section: { type: "string", description: "get/forget: profile|printers|materials|prints|corrections|all." },
        path: { type: "string", description: "set: dotted path, e.g. \"profile.defaultMaterial\" or \"profile.temps.petg.nozzle\"." },
        value: { type: ["string", "number", "boolean"], description: "set: value for `path`." },
        values: { type: "object", description: "set: object of profile keys to values, e.g. {\"defaultMaterial\":\"petg\",\"brim\":\"auto\"}." },
        machine: { type: "string", description: "learn: printer to attach facts to." },
        material: { type: "string", description: "learn: material to attach facts to (pla, petg, abs...)." },
        notes: { type: ["string", "array"], items: { type: "string" }, description: "learn/feedback: free-form facts, e.g. \"supports fused at 0.26 mm gap\"." },
        print: { type: ["string", "number"], description: "feedback: \"last\" (default), 1-based index, or part of the output/mesh name." },
        outcome: { type: "string", enum: ["success", "failed", "partial"], description: "feedback: how the print actually ended." },
        rating: { type: "number", minimum: 1, maximum: 5, description: "feedback: optional quality rating." },
        corrections: { type: "object", description: "feedback: settings that fixed a problem, e.g. {\"supportTopZDistance\":0.3}." },
        note: { type: "string", description: "feedback: why the correction was needed." },
        key: { type: "string", description: "forget: entry to remove (printer name, material, print id)." },
        confirm: { type: "boolean", description: "forget section=all requires confirm: true." },
        file: { type: "string", description: "export/import: JSON file path." },
      },
    },
  },
  {
    name: "flash_advise",
    description:
      "Personalized print plan before slicing: analyzes the mesh, takes machine/material/quality from memory unless " +
      "overridden, decides orientation, supports and brim, lists risks (wet PETG, open frame with ABS, tall parts), " +
      "reports how much of the bed the job actually uses and how many more parts fit next to it (flash_pack), says " +
      "when the material is only a memory default and must be confirmed with the user, shows what is already known " +
      "about this user and similar past prints, and returns a ready-to-paste flash_slice call. Use it when the user " +
      "asks \"how should I print this?\", before slicing an unfamiliar model, and instead of guessing a material.",
    inputSchema: {
      type: "object",
      properties: {
        stl: { type: "string", description: "Mesh path (.stl/.3mf/.obj) to plan for." },
        machine: { type: "string", description: "Override the remembered machine." },
        material: { type: "string", enum: ["pla", "petg", "abs", "asa", "tpu"], description: "Override the remembered material." },
        quality: { type: "string", enum: ["fine", "standard", "draft"], description: "Override the remembered quality." },
        supports: { type: ["string", "number"], description: "\"auto\" (default), \"none\", \"tree\", \"normal\" or an angle number." },
        supportAngle: { type: "number", description: "Overhang threshold in degrees." },
        brim: { type: "string", enum: ["auto", "none", "outer", "ears"] },
        allowOversize: { type: "boolean", description: "Plan even if the model exceeds the build volume." },
      },
      required: ["stl"],
    },
  },
];

const TOOL_HANDLERS = {
  flash_profiles: toolProfiles,
  flash_slice: toolSlice,
  flash_analyze: toolAnalyze,
  flash_pack: toolPack,
  flash_info: toolInfo,
  flash_printer: toolPrinter,
  flash_memory: toolMemory,
  flash_advise: toolAdvise,
};

// ---------------------------------------------------------- JSON-RPC stdio

const PROTOCOL_VERSION = "2024-11-05";

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (method === "initialize") {
    return { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "flashforge-mcp", version: "1.1.0" } };
  }
  if (method === "tools/list") {
    return { tools: TOOLS };
  }
  if (method === "tools/call") {
    const name = params?.name;
    const handler = TOOL_HANDLERS[name];
    if (!handler) throw new Error(`Unknown tool: ${name}`);
    const result = await handler(params?.arguments || {});
    return result;
  }
  if (method === "ping") return {};
  // Unknown method, not a lifecycle notification: stay silent per MCP.
  return null;
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined || msg.method === undefined) continue; // notification
    try {
      const result = await handleMessage(msg);
      if (result !== null) send({ jsonrpc: "2.0", id: msg.id, result });
    } catch (e) {
      log("ERROR:", e?.stack || e); send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e?.message || e) } });
    }
  }
});

process.stdin.on("end", () => process.exit(0));
if (!existsSync(SLICER)) {
  log(`WARNING: Flash Studio not found at ${SLICER}. Set FLASHSTUDIO_BIN to "flash studio.exe".`);
}
log(`ready; slicer=${SLICER}; profiles=${PROFILES}`);





