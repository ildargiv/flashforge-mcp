# Agent prompts

Prompts that work well with this MCP server. Replace paths and names with your own.

## First run

> Check which FlashForge printers you can slice for, then tell me what you know about my AD5X: build volume, nozzle, materials and the flash_slice settings you would use.

Expected: `flash_profiles` + `flash_printer`.

## Plan before slicing

> Look at `C:\models\bracket.3mf`. Does it fit my AD5X, which side should go down, do I need supports, and what material should I use? Give me the exact slice command.

Expected: `flash_advise`, then `flash_slice` with the returned arguments.

## Slice for PETG

> Slice `C:\models\hook.stl` in PETG with automatic supports and a brim. I use ordinary (non-FlashForge) PETG.

Expected: `flash_slice { material: "petg", supports: "auto", brim: "auto" }`.

## Check a model before printing

> Check whether `C:\models\tree.3mf` fits my printer in any orientation, and how much support material it would need.

Expected: `flash_analyze` with `machine`.

## Multi-color

> Slice `C:\models\figure.3mf` for the AD5X using PLA Basic, PLA Matte, PETG Pro and PLA Silk. Remind me which IFS slots to load.

Expected: `flash_slice` with `filaments` and a note about slot mapping. The agent should also say that
a single-object mesh prints in one material and verify the result with the audit.

## Pack a plate of parts

> I have five of `C:\models\ornament.stl` and three of `C:\models\star.stl`. How should they sit on the
> AD5X plate, and does anything else fit? Then slice the whole plate in PETG.

Expected: `flash_pack { items: [...], brim: 5, brimGap: 0, out: "plate.3mf" }`, then `flash_slice`
on that 3MF. If the set does not fit, the agent should offer a scale, a smaller brim or a second plate
rather than silently dropping parts.

## Material first, always

> Print me this hook.

Expected: the agent asks which filament before slicing (or states the material it remembered and asks
to confirm), then consults `docs/materials.md` for the numbers instead of guessing them.

## Audit a G-code file

> Before I put this plate on the printer: `C:\prints\plate.gcode` — does it actually have the supports
> and the colors I asked for, is the fan off on the first layer, and does everything stay on the bed?

Expected: `flash_info { file: "plate.gcode", check: true }` and its list of warnings.

## Learn from a failed print

> The PETG print from yesterday failed: supports fused to the part and I broke the surface removing them. Remember that and use a bigger support gap next time.

Expected:

```json
{ "action": "feedback", "outcome": "failed",
  "notes": ["supports fused to PETG", "surface damaged on removal"],
  "corrections": { "supportTopZDistance": 0.3 } }
```

## Remember a printer fact

> Remember that my AD5X has the enclosure kit and I always use the High Temp Plate for PETG.

Expected: `flash_memory { action: "learn", machine: "AD5X", notes: [...] }` plus
`set { values: { bedType: "High Temp Plate" } }`.

## Compare two printers

> Which of my printers should print this 260 mm tall vase, and what changes?

Expected: `flash_analyze` with the AD5X (too tall), then `flash_printer` for
Guider 3 Ultra / Guider4, then `flash_advise` for the chosen machine.

## Explain a G-code file

> What is in `C:\prints\part.gcode` — time, layers, material, supports?

Expected: `flash_info`.
