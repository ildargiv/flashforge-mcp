<p align="center">
  <img src="assets/prepared.png" alt="Flash Studio preview: the agent prepared ugol.stl for a FlashForge AD5X PETG print with tree supports, a brim and a 2h 10m estimate" width="100%">
  <br>
  <em>Flash Studio preview of a model the agent prepared: AD5X 0.4 nozzle, PETG, tree supports, brim, 2h 10m.</em>
</p>

<p align="center">
  <img src="assets/banner.svg" alt="FlashForge MCP — AI 3D printing agent for Flash Studio and OrcaSlicer" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Node.js 18+" src="https://img.shields.io/badge/node-%3E%3D18-339933.svg">
  <img alt="MCP server" src="https://img.shields.io/badge/MCP-server-7b61ff.svg">
  <img alt="FlashForge" src="https://img.shields.io/badge/printers-FlashForge-ff8a3d.svg">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-success.svg">
</p>

<p align="center">
  <strong>Languages:</strong>
  <a href="README.md">English</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.zh.md">中文</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.id.md">Bahasa Indonesia</a> ·
  <a href="README.bn.md">বাংলা</a> ·
  <a href="README.ur.md">اردو</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.fa.md">فارسی</a>
</p>

# FlashForge MCP — AI 3D printing agent for Flash Studio & OrcaSlicer

**FlashForge MCP is a [Model Context Protocol](https://modelcontextprotocol.io) server that lets an AI agent prepare and slice 3D models for FlashForge printers** — choose orientation, supports, brim, material and temperatures, then produce a ready-to-print `.gcode` file. It drives the **Flash Studio** CLI (the OrcaSlicer fork bundled with FlashForge printers), so slicing stays local, deterministic and identical to the desktop app.

Ask your agent *"slice this bracket for my AD5X in PETG, supports auto, and check it fits"* — and get a sliced file with a print summary instead of a dozen GUI clicks.

> **At a glance**
> - **What it is:** MCP server (stdio, JSON-RPC 2.0), zero npm dependencies, Node.js 18+.
> - **What it does:** STL / 3MF / OBJ → G-code with geometry-aware orientation, supports and adhesion.
> - **Learns:** remembers your printers, materials, habits and failed prints, then applies them next time.
> - **Printers:** FlashForge AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (incl. HF hotends).
> - **Clients:** Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf — any MCP-capable agent.
> - **Not included:** sending jobs to the printer. This tool slices only.

---

## Table of contents

- [Why this exists](#why-this-exists)
- [Features](#features)
- [Supported printers](#supported-printers)
- [Requirements](#requirements)
- [Install](#install)
- [Connect your AI agent](#connect-your-ai-agent)
- [Tools](#tools)
- [Quick start](#quick-start)
- [How the agent decides](#how-the-agent-decides)
- [Multi-part plates and multi-color](#multi-part-plates-and-multi-color)
- [Agent workflow protocol](#agent-workflow-protocol)
- [Memory and personalization](#memory-and-personalization)
- [Materials and temperatures](#materials-and-temperatures)
- [3MF and Bambu/Orca projects](#3mf-and-bambuorca-projects)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Contributing](#contributing)
- [License](#license)

---

## Why this exists

Slicing for a 3D printer is a chain of small decisions: does the model fit, which side goes down, do overhangs need supports, will the first layer hold, is the filament dry. A GUI hides all of that behind previews and dropdowns, and an AI agent cannot click through it.

The Flash Studio CLI looks like an easy answer, but it has sharp edges that silently ruin prints:

- It **does not resolve `inherits`** in process and filament profiles. Pass a profile as-is and speeds fall back to Orca defaults — walls at 60 mm/s instead of 200, prints twice as long.
- It rejects some bundled profiles that lack `"from": "system"` / `"instantiation": "true"` with a cryptic `from unsupported`.
- It refuses Bambu/Orca `.3mf` containers newer than the bundled CLI (`File Version 2.5.x not supported`).
- It gives no feedback on whether the settings you asked for were actually applied.

This server fixes those problems, adds a geometry analysis step, and exposes the whole workflow as seven MCP tools an agent can reason about.

## Features

- **Geometry analysis before slicing** — bounding box, volume, surface area, bed contact and overhang area, plus five alternative orientations with a fit check for the selected printer.
- **Automatic orientation** — rotates the model only when it clearly removes overhangs or makes it fit (`--orient 1`).
- **Automatic supports** — tree/organic supports are enabled only when the analyzed overhang is real, with material-aware gaps (0.26 mm for PETG, 0.18 mm for PLA).
- **Automatic brim** — outer brim for tall narrow parts and small contact areas.
- **Material presets** — `pla`, `petg`, `abs`, `asa`, `tpu` set the right profile, nozzle/bed temperatures and support gap.
- **Fine-grained overrides** — support style, angle, interface layers, XY clearance, base pattern, raft, fuzzy skin, fan, first-layer speed.
- **Multi-part plates** — `flash_pack` fits a set of models on one bed (brim border included), reports centres in G-code coordinates and plate capacity, and writes a multi-object `.3mf`.
- **G-code audit** — `flash_info check: true` (and every slice) reads the finished file: fan on the first layer, supports that were requested but never generated, colours without a tool change, prime tower off, layout off the plate, truncated tail.
- **Verification after slicing** — the server compares requested settings with the generated G-code and warns when the slicer changed something.
- **Learns your setup** — remembers the machine, material, quality and override habits you actually use, records failed prints and corrections, and applies them to the next slice. Local JSON, no cloud, opt-out.
- **Personalized advice** — `flash_advise` prints a ready-to-paste `flash_slice` call with orientation, supports, brim and risks based on the model and your history.
- **Portable profile resolution** — machines, processes and filaments are matched by `compatible_printers`, not by filename guesses, so the whole FlashForge lineup works with short names like `"Creator 5"` or `"Guider4 HF"`.
- **Multi-material** — up to 4 filaments on AD5X/Guider 4 (IFS), 4 hotends on Creator 5, 2 on Guider 3 Ultra.
- **3MF fallback** — if the CLI rejects a newer 3MF, the server extracts the mesh itself and slices an STL.

## Supported printers

| Family | Build volume, mm | Nozzles | Notes |
|---|---|---|---|
| **FlashForge AD5X** (default) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS, 4 spools, open frame, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | single material |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | single material |
| Adventurer 3 Series | 150 × 150 × 150 | 0.4 / 0.6 | compact bed |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 independent hotends |
| Guider 2s | 280 × 250 × 300 | 0.4 | enclosed, PLA-oriented profiles |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotends, tall chamber |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, high-flow hotends |

Machine names are resolved by family: `machine: "AD5X"`, `"AD5X 0.6 nozzle"`, `"Creator 5"`, `"Guider 3 Ultra"`, `"Guider4 0.4 HF"`. If no nozzle is given, 0.4 mm is used. `flash_profiles` lists every concrete profile with its build volume.

## Requirements

- **Node.js 18+** (no npm packages to install).
- **Flash Studio** (the Orca-Flashforge desktop app) installed — it ships the CLI and all printer profiles.
  - Windows default: `C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`
  - Override with `FLASHSTUDIO_BIN` and, if needed, `FLASHSTUDIO_PROFILES`.
- A MCP-capable agent: Claude Desktop, Claude Code, Cursor, OpenCode, Cline, Windsurf, ChatGPT/Codex via an MCP bridge, etc.

> Flash Studio is a Windows desktop application. On Linux/macOS, point `FLASHSTUDIO_BIN` at a compatible Flash Studio/Orca-Flashforge build.

## Install

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node --version          # 18 or newer
node smoke.mjs flash_profiles   # verifies the install and lists printer profiles
```

Nothing to `npm install` — the server uses only the Node standard library.

## Connect your AI agent

### Claude Desktop

Edit `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "flashforge": {
      "command": "node",
      "args": ["C:\\path\\to\\flashforge-mcp\\server.mjs"]
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json` uses the same shape:

```json
{
  "mcpServers": {
    "flashforge": {
      "command": "node",
      "args": ["C:\\path\\to\\flashforge-mcp\\server.mjs"]
    }
  }
}
```

### OpenCode

`opencode.json`:

```json
{
  "mcp": {
    "flashforge": {
      "type": "local",
      "command": ["node", "C:\\path\\to\\flashforge-mcp\\server.mjs"],
      "enabled": true
    }
  }
}
```

Restart the client and ask: *"What FlashForge printers can you slice for?"* — the agent should call `flash_profiles`.

### Optional: the agent skill

`skill/flash-studio/SKILL.md` is a ready-made skill that states the working rules discussed above
(ask the material, consult the filament guide, plan the plate, verify supports and colors, fix Z before
temperatures). For OpenCode, copy the folder into your skills directory:

```
cp -r skill/flash-studio ~/.config/opencode/skills/
```

For Claude Code, add the same file to your project's `CLAUDE.md` or as a skill; for other agents paste
the protocol into the system prompt. It only describes how to use the seven MCP tools — nothing to
install.

## Tools

| Tool | Purpose |
|---|---|
| `flash_profiles` | List machines (with build volumes), processes and filaments from the installed Flash Studio. `filter` narrows the list, e.g. `"AD5X"`, `"PETG"`, `"Creator"`. |
| `flash_printer` | Inspect one printer or the whole lineup: build volume, nozzle, layer range, multi-material capacity, enclosure, compatible processes and filaments, temperature envelope, plus learned usage and notes. |
| `flash_analyze` | Geometry report without slicing: size, volume, bed contact, overhang area, five rotated orientations, fit check, recommendations. Works with STL, OBJ and 3MF. |
| `flash_pack` | Plan a plate of several parts: brim-aware footprints, packing with 90° rotation, part centres in G-code coordinates, bed fill and capacity, `out` writes a multi-object `.3mf`. |
| `flash_advise` | Personalized plan before slicing: machine/material/quality from memory, orientation, supports, brim, risks, similar past prints and a ready-to-paste `flash_slice` call. |
| `flash_slice` | Slice a mesh to `.gcode`. Returns time, layers, filament usage, supports/brim weight, temperatures, applied settings and warnings. Audits the produced file. Records the job in memory. |
| `flash_info` | Parse an existing `.gcode`: printer, time, layers, filament, supports, infill, temperatures, file size. `check: true` adds an independent audit (first-layer fan, missing supports, colours without a tool change, layout off the plate, truncated file). |
| `flash_memory` | Show, set or clear learned preferences; attach facts to a printer/material; report a print outcome and corrections; export/import the profile. |

### `flash_slice` parameters

**Model and output**

| Parameter | Description |
|---|---|
| `stl` | Path to `.stl`, `.3mf` or `.obj` (absolute or relative to the current directory). |
| `out` | Output `.gcode` path. Defaults to `<mesh name>.gcode`. |
| `allowOversize` | Slice even if the model exceeds the build volume (rejected by default). |

**Printer and quality**

| Parameter | Description |
|---|---|
| `machine` | Machine name or family: `"AD5X"`, `"AD5X 0.6 nozzle"`, `"Creator 5"`, `"Guider 3 Ultra"`, `"Guider4 0.4 HF"`, `"Adventurer 3"`. Default: `Flashforge AD5X 0.4 nozzle`. |
| `quality` | `fine` (smallest layer), `standard` (closest to 0.20 mm), `draft` (largest). Families without the label (Guider 2s uses Detail/Optimal/Standard) get the nearest layer height. |

**Material**

| Parameter | Description |
|---|---|
| `material` | `pla`, `petg`, `abs`, `asa`, `tpu` — selects the profile, temperatures and support gap. |
| `filament` | Explicit profile name (partial match), overrides `material`. Nozzle-specific variant is chosen automatically. |
| `filaments` | Array of up to 4 names for multi-material jobs. |
| `nozzleTemp`, `bedTemp` | Temperature overrides for third-party filament. |
| `color` | G-code metadata colour for all filaments (name or `#RRGGBB`). The physical colour comes from the spool in the IFS slot. |
| `colors` | Per-filament colours in `filaments` order, up to 4 (names or `#RRGGBB`). Overrides `color`. |
| `bedType` | Build plate type, default `"High Temp Plate"`. |

**Geometry and supports**

| Parameter | Description |
|---|---|
| `orient` | `"auto"` (default), `true`/`"always"`, `false`. Auto rotates only when overhang drops sharply or the model starts fitting. |
| `supports` | `"auto"` (default), `"none"`, `"tree"`, `"normal"`, or a number = tree support angle. |
| `supportAngle` | Overhang threshold in degrees from vertical. |
| `supportStyle` | `organic` / `tree_slim` / `tree_hybrid` for tree; `grid` / `snug` for normal. |
| `supportOnBuildPlateOnly` | Supports may start only on the build plate. |
| `supportTopZDistance`, `supportBottomZDistance` | Gap between support and part, mm. |
| `supportObjectXyDistance` | Horizontal clearance, mm. |
| `supportBasePattern`, `supportBasePatternSpacing` | Support base pattern and spacing. |
| `supportInterfaceTopLayers`, `supportInterfaceBottomLayers`, `supportInterfacePattern`, `supportInterfaceSpacing` | Dense interface layers under/over overhangs. |

**Adhesion**

| Parameter | Description |
|---|---|
| `brim` | `"auto"`, `"none"`, `"outer"`, `"ears"`. Auto adds an outer brim for tall/narrow parts and small contact. |
| `brimWidth`, `brimGap` | Brim width and gap, mm. |
| `raft` | `true` (3 layers) or number of layers. |
| `firstLayerSpeed`, `closeFanLayers` | First-layer speed and fan-off layer count. |

**Other**

| Parameter | Description |
|---|---|
| `infill` | Sparse infill density, %. |
| `fuzzySkin` | `none` / `external` / `all`, with `fuzzySkinThickness` and `fuzzySkinPointDistance`. |

## Quick start

```
flash_analyze { stl: "bracket.3mf", machine: "AD5X" }
flash_slice   { stl: "bracket.3mf", material: "petg", supports: "auto", brim: "auto" }
flash_slice   { stl: "part.stl", machine: "Creator 5", quality: "fine" }
flash_pack    { items: [{ mesh: "ornament.stl", count: 5 }], brim: 5, brimGap: 0, out: "plate.3mf" }
flash_slice   { stl: "plate.3mf", filaments: ["PLA Basic", "PLA Matte", "PETG Pro", "PLA Silk"] }
flash_info    { file: "bracket.gcode", check: true }
```

More agent-ready prompts in [`examples/prompts.md`](examples/prompts.md).

## How the agent decides

The intended order is **fit → orientation → supports → brim → material**:

1. **Does it fit?** `flash_analyze` checks every orientation against the build volume. If none fits, scale or cut the model; if a 90° Z rotation helps, rotate the mesh (the CLI cannot rotate around Z).
2. **Orientation.** Auto-rotate when overhangs exceed 80 mm² and drop by at least 65%, or when the model stops overflowing the bed. Example: a T-shaped part goes from 1600 mm² overhang and 53 min to 64 mm² and 15 min.
3. **Supports.** Auto-enables tree/organic when overhang area exceeds `max(40 mm², 0.2% of surface area)`. Grids, lattices and vases are usually printed without supports.
4. **Adhesion.** Auto-brim when height / smallest side > 4, contact area < 30% of the footprint, or contact < 30 mm².
5. **Material.** PLA 215/60, PETG 250/80, ABS/ASA 260/100, TPU 225/45, with support gaps tuned so supports don't fuse to the part.

## Multi-part plates and multi-color

**A brim is part of the footprint.** With `brim: 5, brimGap: 0` every part occupies its own size plus
10 mm on each side, which on a 220 mm plate is often the difference between "fits" and "does not fit".
`flash_pack` packs with that border included, tries both orientations per part and answers three
questions the slicer will not: does the set fit, what are the part centres in G-code coordinates
(measured from the bed corner), and how many more parts of this size would still fit. When the set
does not fit it names the leftovers and offers a uniform scale, a smaller brim, or a second plate.

With `out` it also writes a **multi-object `.3mf`** — one object per part, position and rotation in the
item transform. Slicing that file is one job, and it is the only way to give each part its own
extruder. The slicer may centre the whole group on the plate; the relative layout, gaps and margins are
kept, so use the numbers to reason about capacity, not to fight the GUI.

```
flash_pack { items: [{ mesh: "ornament.stl", count: 5 }, { mesh: "star.stl", count: 3 }],
             machine: "AD5X", brim: 5, brimGap: 0, gap: 5, margin: 3, out: "plate.3mf" }
flash_slice { stl: "plate.3mf", filaments: ["PLA Basic", "PLA Matte"] }
```

**Colors have to be verified, not assumed.** `filaments: [...]` loads up to four filament profiles and
forces the prime (purge) tower on, because a colour change without it smears the previous colour over
the part. A plain STL is one object, so it prints in one material no matter how many are loaded —
multi-color needs the multi-object 3MF. Every file produced is audited, and `flash_info` with
`check: true` re-audits any existing file: materials without a single tool change, prime tower off,
more materials than the machine has spools, the fan running on the first layer for PETG/ABS, a brim
that runs off the plate, a truncated tail.

## Agent workflow protocol

The tools are ordered so that the correct workflow is the easy one. The skill in
[`skill/flash-studio/SKILL.md`](skill/flash-studio/SKILL.md) states the same rules for the agent:

1. **Ask which material.** Never guess it. If `flash_advise` took it from memory, it says so
   ("уточни материал") and the agent confirms with the user first — material decides temperatures,
   fan, first-layer speed, adhesion and support gap.
2. **Consult the filament guide** ([`docs/materials.md`](docs/materials.md)) instead of recalling
   numbers: it is generated from the installed profiles, and things like PLA LW having flow 0.70 or
   PETG Pro needing 265 °C are exactly what memory gets wrong.
3. **Plan the bed before slicing** with `flash_pack` — several models, copies, batches, "what else
   fits" — and offer the companion parts the capacity line allows.
4. **Supports from geometry, then checked in the file**: `supports: "auto"` only enables them when the
   measured overhang is real, and the audit counts support segments so a wrong profile cannot hide a
   missing (or unwanted) support.
5. **Check multi-color settings** with the audit after every multi-filament slice.
6. **When a print lifts off the plate, fix Z before temperatures** — clean nozzle and plate, full
   recalibration, first-layer test, 0.01–0.02 mm Z-offset steps; the guide has the full order.

## Memory and personalization

The server keeps a small local profile so the agent does not start from zero every time. It lives in `~/.flashforge-mcp/memory.json` (override with `FLASHFORGE_MCP_HOME`), contains no telemetry, and can be turned off with `FLASHFORGE_MCP_NO_MEMORY=1`.

What it learns:

- **Your defaults** — machine, material, quality, supports, brim, infill, bed type. Explicit values always win; omitted arguments are filled from memory and the summary lists what was applied (e.g. `material=petg, brim=auto`).
- **Habits per printer** — which quality/support/brim settings you actually choose, and repeated overrides such as `supportTopZDistance=0.3` after supports fused. A learned override is applied automatically after 2+ matching choices at 60%+ share; a `feedback` correction is weighted as three votes and applies on the next slice.
- **Material temperatures** — when you pass `nozzleTemp`/`bedTemp` for a material three times with the same value, that becomes the remembered temperature for it.
- **Print history** — every successful slice is logged (mesh, machine, material, time, grams, supports, brim, orientation, warnings). `flash_memory action=feedback` marks it `success`/`failed`/`partial`, adds a rating and notes, and records corrections for next time.
- **Facts** — `flash_memory action=learn` attaches free-form notes to a printer or material ("supports fused at 0.26 mm", "dry PETG 4 h").

Typical loop:

```
flash_printer  { machine: "AD5X" }
flash_advise   { stl: "bracket.3mf" }
flash_slice    { stl: "bracket.3mf" }
# after the print:
flash_memory   { action: "feedback", outcome: "failed",
                 notes: ["supports fused"], corrections: { supportTopZDistance: 0.3 } }
```

`flash_advise` combines the geometry report with memory: it states the plan, the risks, what it already knows about you, similar past prints and the exact `flash_slice` arguments. If nothing is learned yet it says so and the first slice becomes the start of the profile.

Memory is plain JSON — you can edit it, `export`/`import` it, or `forget` a printer, material, print list, corrections, preferences, or everything (`section: "all", confirm: true`).

## Materials and temperatures

| `material` | Nozzle / bed, °C | Support gap, mm | Base profile |
|---|---|---|---|
| `pla` | 215 / 60 | 0.18 | `Flashforge PLA Basic` |
| `petg` | 250 / 80 | 0.26 | `Flashforge HS PETG` |
| `abs` | 260 / 100 | 0.20 | `Flashforge ABS Basic` |
| `asa` | 260 / 100 | 0.20 | `Flashforge ASA Basic` |
| `tpu` | 225 / 45 | 0.22 | `Flashforge TPU 95A` |

For third-party PETG, `material: "petg"` plus `nozzleTemp: 245` is a safe start. Dry PETG for 4–6 hours at 65 °C if you hear popping or see stringing.

The presets above are a starting point, not the whole picture. **[`docs/materials.md`](docs/materials.md)**
lists every filament profile shipped with Flash Studio for the AD5X (temperatures, fan windows, flow,
pressure advance, volumetric cap, Tg) read straight from the installed files, plus which material to
pick for which job, why PETG tears smooth PEI, why ABS/ASA fail on an open frame, and the order of
operations when a print will not stick.

## 3MF and Bambu/Orca projects

Bambu Studio and OrcaSlicer save meshes in `3D/Objects/*.model` and reference them from `3D/3dmodel.model` with a transform. The server parses both the container and the transforms, so analysis works on those files even when the CLI refuses the container version.

If the bundled CLI rejects a newer project (`File Version 2.5.x not supported by current cli version 2.4.2`), `flash_slice` extracts the mesh, writes a temporary STL and slices it. Multi-object projects are merged in that fallback — check the preview.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `from unsupported` | A vendor profile is missing `"from": "system"` / `"instantiation": "true"`. The server patches its own copies; make sure you run the latest version. |
| `File Version 2.5.0.66 not supported` | Newer 3MF container. The server falls back to mesh extraction automatically. |
| Prints take twice as long as in the GUI | Profiles were loaded without flattening `inherits`. Always slice through this MCP server, not the raw CLI. |
| `Generic PETG` picks the wrong printer | It is not compatible with AD5X in the bundled profiles. Use `material: "petg"` (HS PETG base). |
| Supports fuse to PETG | Increase `supportTopZDistance` to 0.28–0.30 mm and keep the part cool. |
| Model rejected as oversize | Rotate/scale it, or pass `allowOversize: true` if you know what you are doing. |
| Nothing to be sliced | The model is outside the printable volume (often after scaling or a transform). Check `flash_analyze`. |

More detail in [`docs/troubleshooting.md`](docs/troubleshooting.md).

## FAQ

**Can an AI agent slice a 3D model?**
Yes. The agent needs a deterministic tool that turns a mesh into G-code. This MCP server wraps the Flash Studio/OrcaSlicer CLI and adds the geometry checks an agent needs to make sensible choices, so the result is reproducible.

**Does this work with OrcaSlicer or Bambu Studio?**
It drives Flash Studio, the Orca-Flashforge fork installed with FlashForge printers. Profiles are OrcaSlicer-compatible. Bambu/Orca `.3mf` projects are read for analysis and can be sliced via the mesh-extraction fallback.

**Which printers are supported?**
FlashForge AD5X, Adventurer 3 / 5M / 5M Pro / A5, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro. Any printer profile bundled with Flash Studio is resolved automatically, including HF hotends.

**Do I need a 3D printer to use it?**
No. You need Flash Studio installed (for its CLI and profiles). Slicing works offline; only actual printing needs hardware.

**Can it choose supports and orientation automatically?**
Yes. `flash_analyze` measures overhangs and bed contact, `orient: "auto"` rotates only on a real win, and `supports: "auto"` enables tree supports only when overhangs justify them.

**Does it work with ChatGPT, Claude, Cursor or OpenCode?**
Yes — it is a standard stdio MCP server, so any MCP client can use it. Configuration examples are above.

**Does it send the file to the printer?**
No. It slices locally and returns a `.gcode` file. Uploading/printing is left to Flash Studio, the printer's LAN API or your own automation.

**Does the agent remember my printer and preferences?**
Yes. It stores them locally in `~/.flashforge-mcp/memory.json`: default machine/material/quality, per-printer habits, repeated overrides, material temperatures and print history. Later slices use them automatically, and `flash_advise` explains what it took from memory. Nothing is sent anywhere.

**Can I reset or move the learned profile?**
Yes. `flash_memory { action: "forget", section: "all", confirm: true }` clears it, `export`/`import` moves it to another machine, and `FLASHFORGE_MCP_NO_MEMORY=1` disables writing entirely.

**Is it free?**
Yes, MIT licensed. No telemetry, no cloud calls.

**Does it support multi-color printing?**
It can slice with up to 4 filaments (IFS on AD5X/Guider 4, four hotends on Creator 5). Slot assignment happens on the printer/Flash Studio side. A prime (purge) tower is turned on automatically for multi-material jobs, and the G-code audit reports when the colour change never happened — which is what you get if you pass several filaments for a single-object mesh: colors need a multi-object `.3mf` (see `flash_pack`).

**Can it put several models on one plate?**
Yes — `flash_pack` measures every mesh, treats the brim as part of the footprint, packs the bed with rotation, prints part centres in G-code coordinates, tells you the plate capacity ("how many more of these fit") and can write the layout as a multi-object `.3mf` that slices as one job.

**Why not just use the slicer GUI?**
For a human, the GUI is great. For an agent that has to answer "will this print, and how?", a CLI with geometry analysis and verification is faster, scriptable and auditable.

## Contributing

Issues and pull requests are welcome. Please run the checks before opening a PR:

```bash
node --check server.mjs
node --test test/mcp.test.mjs
```

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for details.

## License

[MIT](LICENSE) © 2026 ildargiv

---

**Search topics:** MCP server for 3D printing · AI 3D printing agent · Model Context Protocol 3D printer · OrcaSlicer MCP · Flash Studio CLI · FlashForge AD5X MCP · Creator 5 · Guider 4 · automatic supports · STL to G-code automation · Claude 3D printing · ChatGPT 3D printing · Cursor MCP · OpenCode MCP
