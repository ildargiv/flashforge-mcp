# FlashForge MCP — Agen AI untuk pencetakan 3D (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

Server MCP yang memungkinkan agen AI menyiapkan dan mengiris model 3D untuk printer **FlashForge**: memilih orientasi, support, brim, material dan suhu, lalu menghasilkan `.gcode` siap cetak. Ia memakai CLI **Flash Studio** (fork OrcaSlicer yang dibundel dengan FlashForge), jadi pengirisan tetap lokal dan reproducible.

Minta agen: *"iris bracket ini untuk AD5X saya dengan PETG, support otomatis, dan cek apakah muat"* — Anda mendapat berkas dan ringkasan, bukan puluhan klik di GUI.

> **Ringkas**
> - Server MCP (stdio, JSON-RPC 2.0), tanpa dependensi npm, Node.js 18+.
> - STL / 3MF / OBJ → G-code dengan orientasi, support dan adhesi berbasis geometri.
> - Mempelajari printer, material dan kebiasaan setting Anda, lalu menerapkannya.
> - Printer: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (termasuk HF).
> - Klien: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf.

## Fitur

- **Analisis geometri sebelum mengiris** — ukuran, volume, luas permukaan, kontak bed, luas overhang, lima orientasi alternatif dan cek muat.
- **Orientasi otomatis** — hanya memutar bila overhang turun tajam atau model jadi muat (`--orient 1`).
- **Support otomatis** — tree/organic hanya saat overhang nyata, gap sesuai material (PETG 0.26 mm, PLA 0.18 mm).
- **Brim otomatis** — brim luar untuk bagian tinggi/sempit atau kontak kecil.
- **Preset material** — `pla`, `petg`, `abs`, `asa`, `tpu`: profil, suhu nozzle/bed, gap support.
- **Override detail** — gaya/ sudut support, lapisan interface, jarak XY, pola base, raft, fuzzy skin, fan, kecepatan lapisan pertama.
- **Verifikasi setelah slicing** — setting yang diminta dibandingkan dengan G-code nyata; perubahan dilaporkan.
- **Seluruh lineup** — mesin/proses/filamen diselesaikan via `compatible_printers`; nama pendek `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`.
- **Multimaterial** — hingga 4 filamen di AD5X/Guider 4 (IFS), 4 hotend di Creator 5, 2 di Guider 3 Ultra.
- **Fallback 3MF** — bila CLI menolak kontainer 3MF baru, server mengekstrak mesh dan mengiris STL.

## Printer yang didukung

| Keluarga | Volume, mm | Nozzle | Catatan |
|---|---|---|---|
| **AD5X** (default) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 spool, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | satu material; Pro tertutup |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | satu material |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | bed tertutup kecil |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 hotend independen |
| Guider 2s | 280 × 250 × 300 | 0.4 | tertutup, profil PLA |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotend, chamber tinggi |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, hotend high-flow |

## Instalasi

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Perlu Node.js 18+ dan Flash Studio (CLI + profil). Path default:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; ubah dengan `FLASHSTUDIO_BIN` dan `FLASHSTUDIO_PROFILES`.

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

## Alat

| Alat | Fungsi |
|---|---|
| `flash_profiles` | Daftar mesin (dengan volume), proses, filamen; `filter` |
| `flash_printer` | Spesifikasi printer, profil kompatibel, rentang suhu, penggunaan yang dipelajari |
| `flash_analyze` | Laporan geometri: ukuran, volume, kontak, overhang, rotasi, muat |
| `flash_pack` | Beberapa bagian di satu plate: tata letak termasuk brim, koordinat, 3MF multi-objek. |
| `flash_advise` | Rencana cetak personal dan panggilan `flash_slice` siap tempel |
| `flash_slice` | Iris ke G-code dengan verifikasi; waktu, lapisan, filamen, support, peringatan; dicatat ke memori |
| `flash_info` | Analisis `.gcode` yang ada |
| `flash_memory` | Lihat/set/learn/feedback/hapus/export/import memori lokal |

## Memori dan personalisasi

Memori di `~/.flashforge-mcp/memory.json` (`FLASHFORGE_MCP_HOME` mengganti folder; `FLASHFORGE_MCP_NO_MEMORY=1` menonaktifkan penulisan). Tidak ada data yang dikirim keluar.

- Menyimpan mesin, material, kualitas, support, brim, infill, tipe bed default.
- Mempelajari kebiasaan per printer dan override berulang (mis. `supportTopZDistance=0.3`).
- Menyimpan suhu umum tiap material.
- Mencatat waktu, gram, support, brim, orientasi dan peringatan setiap cetakan.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` menyimpan kegagalan dan koreksi, lalu diterapkan otomatis.

## Lisensi

[MIT](LICENSE) © 2026 ildargiv
