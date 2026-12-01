# Troubleshooting

## The server starts but every slice fails

Run the smoke test first:

```bash
node smoke.mjs flash_profiles
```

If it prints a machine list, the server and profiles are fine and the problem is in
the call or in the slicer. If it prints `WARNING: Flash Studio not found`, set:

```powershell
$env:FLASHSTUDIO_BIN = "D:\Apps\Flash Studio\flash studio.exe"
$env:FLASHSTUDIO_PROFILES = "D:\Apps\Flash Studio\resources\profiles\Flashforge"
```

## `from unsupported`

Some bundled process profiles (all four Guider 2s processes, for example) lack
`"from": "system"` and `"instantiation": "true"`. Flash Studio rejects them.
The server writes patched copies before calling the CLI, so this error means an
old version is running — update the repo.

## `File Version 2.5.0.66 not supported by current cli version 2.4.2`

The `.3mf` container is newer than the bundled CLI. `flash_slice` extracts the
mesh from the container, writes a temporary STL and slices that. Multi-object
projects are merged in this fallback, so check the preview.

`flash_analyze` reads these files directly and does not need the fallback.

## `plate 1: Nothing to be sliced`

The mesh is outside the printable volume — commonly after a bad transform, a
scaled model or an object that is fully below the bed. Run `flash_analyze` to see
the bounding box, then fix the mesh or pass a correctly oriented file.

## Prints take twice as long as in the GUI

Profiles were passed to the CLI without resolving `inherits`. Speeds fall back
to Orca defaults (60 mm/s walls). Always slice through this MCP server; it
flattens the profile chain, including ancestors from `OrcaFilamentLibrary`.

## `Generic PETG` is incompatible

In the bundled profiles `Generic PETG` is not compatible with AD5X and makes the
CLI fall back to a slow machine definition. Use `material: "petg"` (HS PETG base)
with `nozzleTemp` 245–255 and `bedTemp` 80.

## Supports fuse to the part

- PETG: `supportTopZDistance` 0.28–0.30 mm, `supportInterfaceTopLayers` 2–3.
- PLA: 0.18–0.22 mm is usually enough.
- Dry the filament: PETG absorbs water and strings into the support interface.
- Record the fix so it is applied next time:

```json
{ "action": "feedback", "outcome": "partial", "corrections": { "supportTopZDistance": 0.3 } }
```

## The learned defaults are wrong

Override explicitly — explicit arguments always win. Then correct memory:

```json
{ "action": "set", "values": { "defaultMaterial": "pla" } }
```

or remove one printer:

```json
{ "action": "forget", "section": "printer", "key": "Flashforge AD5X 0.4 nozzle" }
```

## Where is my data?

`~/.flashforge-mcp/memory.json`, or `$FLASHFORGE_MCP_HOME/memory.json`. Delete the
file for a full reset, or disable writing with `FLASHFORGE_MCP_NO_MEMORY=1`.

## CI passes locally but not on GitHub Actions

The tests run without Flash Studio installed (`FLASHSTUDIO_BIN` points to a
missing file). They only check the MCP handshake, tool list, memory and error
handling — not slicing. If you add a slicing test, guard it with a check that
the binary exists.
