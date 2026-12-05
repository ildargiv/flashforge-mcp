# FlashForge MCP — 3D پرنٹنگ کے لیے AI ایجنٹ (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCP سرور جو AI ایجنٹ کو **FlashForge** پرنٹرز کے لیے 3D ماڈل تیار اور سلائس کرنے دیتا ہے: orientation، supports، brim، material اور temperatures چن کر پرنٹ-ready `.gcode` بناتا ہے۔ یہ **Flash Studio** CLI (FlashForge کے ساتھ آیا OrcaSlicer fork) استعمال کرتا ہے، اس لیے slicing local اور reproducible رہتی ہے۔

ایجنٹ سے کہیں: *"یہ بریکٹ میرے AD5X کے لیے PETG میں سلائس کرو، auto supports، اور جانچو کہ یہ fit ہوتا ہے"* — GUI میں درجنوں کلکس کے بجائے فائل اور پرنٹ خلاصہ ملتا ہے۔

> **ایک نظر میں**
> - MCP سرور (stdio, JSON-RPC 2.0)، کوئی npm dependency نہیں، Node.js 18+۔
> - STL / 3MF / OBJ → G-code، geometry-based orientation، supports اور adhesion۔
> - آپ کے printer، material اور setting کی عادات سیکھتا ہے، پھر اگلی بار لاگو کرتا ہے۔
> - Printers: AD5X، Adventurer 5M / 5M Pro / A5 / 3، Creator 5 / 5 Pro، Guider 2s / 3 Ultra / 4 / 4 Pro (HF سمیت)۔
> - Clients: Claude Desktop، Claude Code، ChatGPT/Codex، Cursor، OpenCode، Cline، Windsurf۔

## خصوصیات

- **Slicing سے پہلے geometry analysis** — size، volume، surface area، bed contact، overhang area، پانچ alternative orientations اور fit check۔
- **Auto orientation** — صرف تب گھوماتا ہے جب overhang واضح کم ہو یا model fit ہو جائے (`--orient 1`)۔
- **Auto supports** — tree/organic صرف واقعی overhang پر، material کے مطابق gap (PETG 0.26 mm، PLA 0.18 mm)۔
- **Auto brim** — اونچے/پتلے یا کم contact والے حصوں کے لیے outer brim۔
- **Material presets** — `pla`، `petg`، `abs`، `asa`، `tpu`: profile، nozzle/bed temperature، support gap۔
- **Fine overrides** — support style/angle، interface layers، XY distance، base pattern، raft، fuzzy skin، fan، first-layer speed۔
- **Verification** — slicing کے بعد requested settings کا real G-code سے موازنہ؛ تبدیلی پر warning۔
- **Whole lineup** — machine/process/filament `compatible_printers` سے resolve؛ مختصر نام `"Creator 5"`، `"Guider4 HF"`، `"AD5M"`۔
- **Multimaterial** — AD5X/Guider 4 پر IFS سے 4 filaments، Creator 5 پر 4 hotends، Guider 3 Ultra پر 2۔
- **3MF fallback** — CLI نیا 3MF container reject کرے تو server mesh نکال کر STL slice کرتا ہے۔

## Supported printers

| Family | Build volume, mm | Nozzles | Notes |
|---|---|---|---|
| **AD5X** (default) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 spools، PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | single material؛ Pro enclosed |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | single material |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | small enclosed bed |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 independent hotends |
| Guider 2s | 280 × 250 × 300 | 0.4 | enclosed، PLA profiles |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotends، tall chamber |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS، high-flow hotends |

## Install

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Node.js 18+ اور Flash Studio (CLI + profiles) ضروری۔ Default path:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`؛ `FLASHSTUDIO_BIN` اور `FLASHSTUDIO_PROFILES` سے بدلیں۔

Claude Desktop / Cursor:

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

OpenCode:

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

## Tools

| Tool | Use |
|---|---|
| `flash_profiles` | Machines (with volume)، processes، filaments؛ `filter` |
| `flash_printer` | Printer specs، compatible profiles، temperature range، learned usage |
| `flash_analyze` | Geometry report: size، volume، contact، overhang، rotations، fit |
| `flash_pack` | ایک ہی بیڈ پر کئی حصے: بریم سمیت لے آؤٹ، کوآرڈینیٹس، ملٹی آبجیکٹ 3MF۔ |
| `flash_advise` | Personalized print plan اور ready `flash_slice` call |
| `flash_slice` | Slice to G-code with verification؛ time، layers، filament، supports، warnings؛ memory میں record |
| `flash_info` | Parse existing `.gcode` |
| `flash_memory` | View/set/learn/feedback/forget/export/import local memory |

## Memory and personalization

Memory `~/.flashforge-mcp/memory.json` میں (`FLASHFORGE_MCP_HOME` بدلتا ہے؛ `FLASHFORGE_MCP_NO_MEMORY=1` writing بند کرتا ہے)۔ کوئی data باہر نہیں جاتا۔

- Default machine، material، quality، supports، brim، infill، bed type یاد رکھتا ہے۔
- Per-printer habits اور repeated overrides (مثلاً `supportTopZDistance=0.3`) سیکھتا ہے۔
- Material temperatures یاد رکھتا ہے۔
- ہر print کا time، grams، supports، brim، orientation اور warnings لکھتا ہے۔
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` — failure اور correction record، پھر خودکار apply۔

## License

[MIT](LICENSE) © 2026 ildargiv
