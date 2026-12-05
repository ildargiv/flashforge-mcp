# FlashForge MCP — 3D প্রিন্টিংয়ের জন্য AI এজেন্ট (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCP সার্ভার যা AI এজেন্টকে **FlashForge** প্রিন্টারের জন্য 3D মডেল প্রস্তুত ও স্লাইস করতে দেয়: orientation, support, brim, material ও তাপমাত্রা বেছে নিয়ে প্রিন্ট-রেডি `.gcode` তৈরি করে। এটি **Flash Studio** CLI (FlashForge-এর সাথে আসা OrcaSlicer fork) ব্যবহার করে, তাই স্লাইসিং লোকাল ও reproducible থাকে।

এজেন্টকে বলুন: *"এই ব্র্যাকেটটি আমার AD5X-এর জন্য PETG-এ স্লাইস করো, অটো support, এবং দেখো এটি ফিট হয় কি না"* — GUI-তে ডজনের ক্লিকের বদলে ফাইল ও প্রিন্ট সারাংশ পাবেন।

> **এক নজরে**
> - MCP সার্ভার (stdio, JSON-RPC 2.0), কোনো npm নির্ভরতা নেই, Node.js 18+।
> - STL / 3MF / OBJ → G-code, জ্যামিতি-ভিত্তিক orientation, support ও adhesion।
> - আপনার প্রিন্টার, material ও সেটিং অভ্যাস শেখে এবং পরের বার প্রয়োগ করে।
> - প্রিন্টার: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (HF সহ)।
> - ক্লায়েন্ট: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf।

## বৈশিষ্ট্য

- **স্লাইসের আগে জ্যামিতি বিশ্লেষণ** — আকার, আয়তন, পৃষ্ঠ ক্ষেত্র, bed contact, overhang ক্ষেত্র, পাঁচটি বিকল্প orientation ও fit যাচাই।
- **অটো orientation** — কেবল তখন ঘুরায় যখন overhang কমে বা মডেল ফিট হয় (`--orient 1`)।
- **অটো support** — tree/organic কেবল প্রকৃত overhang-এ, material-অনুযায়ী gap (PETG 0.26 mm, PLA 0.18 mm)।
- **অটো brim** — উঁচু/পাতলা বা কম contact-এর অংশে বাইরের brim।
- **Material preset** — `pla`, `petg`, `abs`, `asa`, `tpu`: profile, nozzle/bed তাপমাত্রা, support gap।
- **সূক্ষ্ম override** — support style/angle, interface layer, XY দূরত্ব, base pattern, raft, fuzzy skin, fan, প্রথম layer গতি।
- **স্লাইসের পরে যাচাই** — চাওয়া সেটিং ও আসল G-code তুলনা; বদল হলে সতর্কতা।
- **পুরো lineup** — machine/process/filament `compatible_printers` দিয়ে; ছোট নাম `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`।
- **Multimaterial** — AD5X/Guider 4-এ IFS দিয়ে 4 filament, Creator 5-এ 4 hotend, Guider 3 Ultra-তে 2।
- **3MF fallback** — CLI নতুন 3MF কনটেইনার rejected করলে server mesh বের করে STL স্লাইস করে।

## সমর্থিত প্রিন্টার

| Family | Volume, mm | Nozzle | নোট |
|---|---|---|---|
| **AD5X** (ডিফল্ট) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 spool, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | এক material; Pro বন্ধ |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | এক material |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | ছোট বন্ধ bed |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 স্বাধীন hotend |
| Guider 2s | 280 × 250 × 300 | 0.4 | বন্ধ, PLA profile |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotend, উঁচু chamber |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, high-flow hotend |

## ইনস্টল

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Node.js 18+ ও Flash Studio (CLI + profile) প্রয়োজন। ডিফল্ট path:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; `FLASHSTUDIO_BIN` ও `FLASHSTUDIO_PROFILES` দিয়ে বদলান।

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

## টুল

| টুল | ব্যবহার |
|---|---|
| `flash_profiles` | Machine (volume সহ), process, filament তালিকা; `filter` |
| `flash_printer` | Printer spec, compatible profile, তাপমাত্রা সীমা, শেখা ব্যবহার |
| `flash_analyze` | জ্যামিতি রিপোর্ট: আকার, আয়তন, contact, overhang, rotation, fit |
| `flash_pack` | একটি বেডে একাধিক অংশ: ব্রিমসহ বিন্যাস, স্থানাঙ্ক, মাল্টি-অবজেক্ট 3MF। |
| `flash_advise` | ব্যক্তিগত প্রিন্ট প্ল্যান ও তৈরি `flash_slice` কল |
| `flash_slice` | G-code স্লাইস, যাচাই; সময়, layer, filament, support, সতর্কতা; memory-তে লিখে |
| `flash_info` | বিদ্যমান `.gcode` বিশ্লেষণ |
| `flash_memory` | লোকাল memory দেখুন/set/learn/feedback/মুছুন/export/import |

## Memory ও ব্যক্তিগত পরামর্শ

Memory `~/.flashforge-mcp/memory.json`-এ (`FLASHFORGE_MCP_HOME` বদলায়; `FLASHFORGE_MCP_NO_MEMORY=1` লেখা বন্ধ)। কোথাও পাঠানো হয় না।

- ডিফল্ট machine, material, quality, support, brim, infill, bed type মনে রাখে।
- Printer-ভিত্তিক অভ্যাস ও পুনরাবৃত্ত override (যেমন `supportTopZDistance=0.3`) শেখে।
- প্রতিটি material-এর সাধারণ তাপমাত্রা মনে রাখে।
- প্রতিটি প্রিন্টের সময়, gram, support, brim, orientation ও সতর্কতা লিখে।
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` — ব্যর্থতা ও সংশোধন লিখে, পরে স্বয়ংক্রিয়ভাবে প্রয়োগ।

## লাইসেন্স

[MIT](LICENSE) © 2026 ildargiv
