# Filament guide for Flashforge printers

*Русская версия: [docs/materials.ru.md](materials.ru.md).*

Numbers below are read from the filament profiles **installed with Flash Studio**
(`resources/profiles/Flashforge/filament/*.json`, resolved through `inherits`), so they are the
values the slicer really uses — not vendor marketing numbers. Regenerate the table with the snippet
at the bottom after a Flash Studio update.

Everything is for the **AD5X with the stock 0.4 mm nozzle** unless stated otherwise.

## What the machine actually allows

| | |
| --- | --- |
| bed | 220 × 220 mm, **max 110 °C** |
| hotend | **max 300 °C**, stock nozzle 0.4 mm hardened steel (0.25 / 0.4 / 0.6 / 0.8 available) |
| max layer height at 0.4 mm | 0.28 mm |
| frame | **open frame**, no chamber heater |
| extruder | direct drive, IFS multi-material (4 spools) |

A 300 °C hotend and a 110 °C bed on paper do **not** mean "engineering materials work": the open
frame is what rules ABS, ASA and PC out, not the temperature.

## Bundled profiles, AD5X 0.4

| filament | nozzle 1st | nozzle | bed 1st | bed | fan min | fan max | fan-off layers | fan overhang | max mm³/s | flow | PA | Tg |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PLA Basic | 215 | 210 | 60 | 60 | 100 | 100 | 1 | 100 | 21 | 0.98 | 0.0325 | 60 |
| HS PLA | 215 | 210 | 60 | 60 | 100 | 100 | 1 | 100 | 25 | 0.98 | 0.0325 | 60 |
| PLA Pro | 215 | 210 | 60 | 60 | 100 | 100 | 1 | 100 | 21 | 0.98 | 0.030 | 60 |
| PLA Matte / Metal / Sparkle / Galaxy / Luminous / Color Change | 215 | 210 | 60 | 60 | 100 | 100 | 1 | 100 | 21 | 0.98 | 0.0325 | 60 |
| PLA Silk | 230 | 230 | 60 | 60 | 100 | 100 | 1 | 100 | 12 | **0.96** | 0.027 | 60 |
| PLA LW (lightweight) | 220 | 220 | 60 | 60 | 100 | 100 | 1 | 100 | 8 | **0.70** | 0.035 | 60 |
| PLA-CF | 215 | 210 | 60 | 60 | 100 | 100 | 1 | 100 | 18 | 0.98 | 0.025 | 60 |
| HS PETG | 240 | 235 | 75 | 75 | 80 | 100 | 1 | 80 | 12 | 0.98 | 0.04 | 70 |
| PETG Pro / Transparent | **265** | **265** | 75 | 75 | **10** | **50** | 2 | 90 | 10 | 0.98 | 0.04 | 70 |
| PETG-CF | 245 | 240 | 75 | 75 | 80 | 100 | 1 | 90 | 12 | 0.98 | 0.035 | 70 |
| ABS Basic | 265 | 260 | 100 | 100 | 10 | 20 | 2 | 80 | 20 | 0.96 | 0.04 | 100 |
| ASA Basic | 265 | 260 | 100 | 100 | 10 | 20 | 2 | 80 | 20 | 0.96 | 0.04 | 100 |
| TPU 95A | 225 | 225 | 45 | 45 | 100 | 100 | 1 | 100 | **3.6** | 1.0 | 0.035 | 60 |
| Generic TPU 85A | 225 | 225 | 45 | 45 | 100 | 100 | 1 | 100 | **3.2** | 1.0 | 0.04 | 60 |

Reading the table:

- **There is no single "PETG" profile.** `HS PETG` is the fast one (235–240 °C, fan 80–100 %);
  `PETG Pro` / `PETG Transparent` are the honest ones (265 °C, fan 10–50 %, two fan-off layers,
  10 mm³/s). Strong thin parts, anything that must not delaminate: use **PETG Pro**.
- **PLA LW has flow 0.70**, not 0.98. Slicing it with a normal PLA profile over-extrudes and the
  surface turns to mud.
- **Silk needs 230 °C, flow 0.96 and lower PA** — on a plain PLA profile the shine disappears and
  seams show.
- **ABS/ASA run at flow 0.96, bed 100 °C, fan 10–20 %.** That is the profile telling you the part
  must stay warm.
- **TPU is capped at 3.2–3.6 mm³/s** — about 25–35 mm/s at 0.4 × 0.2. Anything faster is
  under-extrusion, no matter what the speed field says.

## Picking a material

| job | pick | why |
| --- | --- | --- |
| decoration, ornaments, display models, large props | PLA, PLA Matte | no warping on an open frame, holds fine detail, easy to fix |
| parts that flex, clip or carry load; thin links | PETG (Pro) | prints tough and springy, but demands a slow first layer |
| outdoor, sun, rain | ASA (occasionally ABS) | UV-stable, but needs the enclosure and a wide brim |
| flexible (gaskets, feet, covers) | TPU 95A | direct drive feeds it fine; slow, no fan |
| stiff thin geometry, no shrinkage | PLA-CF | prints like PLA, much stiffer; hardened nozzle required |
| shine, metallic, glow | Silk / Metal / Luminous | pretty, more brittle, narrower temperature window |

**CF-filled materials (PLA-CF, PETG-CF) are abrasive.** The stock AD5X nozzle is hardened steel, so
it is fine; brass nozzles are not.

## Bed adhesion, per material

- **PLA** — easiest. Bed 60, practically up to 70; above that the bottom creeps ("elephant foot").
  Smooth PEI holds it without glue. Let the plate cool before removing.
- **PETG** — sticks *harder* than PLA, and that is the trap: on shiny smooth PEI it can lift the
  coating together with the part. Use the textured / high-temp plate; if only smooth PEI is
  available, put glue stick on as a **release layer**, not as an adhesive. Remove cold.
- **ABS / ASA** — on an open frame the corners lift almost always. Enclosure, bed 100–110, wide brim,
  no drafts. The AD5X enclosure is not airtight; users who add extra heating report the panels
  themselves deforming above ~60 °C.
- **TPU** — grips clean PEI well, fan 0, bed 35–45, remove cold. A brim usually does more harm than
  good.

## First layer not sticking — order of operations

Temperature is almost never the cause. In this order:

1. Wash the plate (hot water + dish soap), dry, do not touch the surface with fingers.
2. Clean the nozzle (brass brush at ~200 °C) and the nozzle-wipe pad. Flashforge's own rule: the
   extruded strand should be 0.50 ± 0.03 mm; below 0.45 mm the nozzle is dirty or worn.
3. Full auto-calibration again (bed level + Z offset).
4. Print a first-layer test and read it: gaps between lines = nozzle too high, ridges and scraping =
   too low, corners of the test lifting = the plate itself is pulling away.
5. Nudge Z offset **in the printer** in 0.01–0.02 mm steps, re-test after every change.
6. Only then touch temperatures and profiles.

For **PETG** additionally: slow first layer (15–25 mm/s), thicker first layer (0.24–0.26 mm), fan off
for at least the first two layers, and dry the filament (60–65 °C, 4–6 h) if it pops or strings.

## Regenerate the table

```python
import glob, json, os
d = r"C:\Program Files\Flashforge\Flash Studio Desktop\resources\profiles\Flashforge\filament"
keys = ["nozzle_temperature_initial_layer", "nozzle_temperature", "hot_plate_temp_initial_layer",
        "hot_plate_temp", "fan_min_speed", "fan_max_speed", "close_fan_the_first_x_layers",
        "overhang_fan_speed", "filament_max_volumetric_speed", "filament_flow_ratio",
        "pressure_advance", "temperature_vitrification"]
for f in sorted(glob.glob(os.path.join(d, "* @FF AD5X.json"))):
    prof = json.load(open(f, encoding="utf-8"))
    depth = 0
    def get(k, cur=prof):
        c = cur
        for _ in range(6):
            if k in c:
                v = c[k]
                return "/".join(map(str, v)) if isinstance(v, list) else str(v)
            parent = c.get("inherits")
            if not parent:
                break
            nxt = glob.glob(os.path.join(d, parent + ".json"))
            if not nxt:
                break
            c = json.load(open(nxt[0], encoding="utf-8"))
        return "-"
    print(os.path.basename(f)[:-5], {k: get(k) for k in keys})
```

The `inherits` walk matters: the CLI (and this server) resolve profiles themselves, and a flat read
of one file leaves fan and temperature keys empty.
