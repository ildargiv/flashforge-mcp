# FlashForge MCP — KI-Agent für 3D-Druck (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCP-Server, mit dem ein KI-Agent 3D-Modelle für **FlashForge**-Drucker vorbereitet und slict: Orientierung, Stützen, Brim, Material und Temperaturen wählen und eine druckfertige `.gcode`-Datei erzeugen. Er nutzt die **Flash Studio**-CLI (der OrcaSlicer-Fork aus dem FlashForge-Paket), daher bleibt das Slicen lokal und reproduzierbar.

Frage den Agenten: *„Slice diesen Halter für meinen AD5X in PETG, automatische Stützen, und prüfe, ob er passt“* — du bekommst die Datei plus Zusammenfassung statt Dutzender GUI-Klicks.

> **Überblick**
> - MCP-Server (stdio, JSON-RPC 2.0), keine npm-Abhängigkeiten, Node.js 18+.
> - STL / 3MF / OBJ → G-code mit geometrischer Orientierung, Stützen und Haftung.
> - Lernt Drucker, Material und Einstellungsgewohnheiten und wendet sie beim nächsten Slice an.
> - Drucker: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (inkl. HF).
> - Clients: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf.

## Funktionen

- **Geometrieanalyse vor dem Slicen** — Größe, Volumen, Fläche, Bettkontakt, Überhangfläche und fünf alternative Orientierungen mit Passprüfung.
- **Automatische Orientierung** — dreht nur, wenn Überhänge deutlich sinken oder das Modell sonst nicht passt (`--orient 1`).
- **Automatische Stützen** — tree/organic nur bei echtem Überhang, mit materialabhängigen Abständen (PETG 0.26 mm, PLA 0.18 mm).
- **Automatischer Brim** — Außenbrim für hohe, schmale Teile und kleine Kontaktflächen.
- **Materialprofile** — `pla`, `petg`, `abs`, `asa`, `tpu`: Profil, Düsen-/Betttemperaturen und Stützabstand.
- **Feine Overrides** — Stützstil/-winkel, Interface-Schichten, XY-Abstand, Basismuster, Raft, Fuzzy Skin, Lüfter, erste Schicht.
- **Verifikation** — nach dem Slicen werden angeforderte Werte mit dem echten G-code verglichen; Abweichungen werden gemeldet.
- **Gesamte Produktlinie** — Maschinen, Prozesse und Filamente werden über `compatible_printers` aufgelöst; kurze Namen wie `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`.
- **Multimaterial** — bis 4 Filamente bei AD5X/Guider 4 (IFS), 4 Hotends bei Creator 5, 2 bei Guider 3 Ultra.
- **3MF-Fallback** — lehnt die CLI einen neuen Container ab, extrahiert der Server die Mesh und slict ein STL.

## Unterstützte Drucker

| Familie | Bauraum, mm | Düsen | Hinweise |
|---|---|---|---|
| **AD5X** (Standard) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 Spulen, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | ein Material; Pro geschlossen |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | ein Material |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | kleines geschlossenes Bett |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 unabhängige Hotends |
| Guider 2s | 280 × 250 × 300 | 0.4 | geschlossen, PLA-Profile |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 Hotends, hohe Kammer |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, High-Flow-Hotends |

## Installation

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Benötigt Node.js 18+ und installiertes Flash Studio (CLI und Profile). Standardpfad:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; überschreibbar mit `FLASHSTUDIO_BIN` und `FLASHSTUDIO_PROFILES`.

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

## Werkzeuge

| Werkzeug | Zweck |
|---|---|
| `flash_profiles` | Maschinen (mit Bauraum), Prozesse und Filamente; `filter` filtert. |
| `flash_printer` | Druckerspezifikation, kompatible Profile, Temperaturbereich, gelernte Nutzung. |
| `flash_analyze` | Geometriebericht: Größe, Volumen, Kontakt, Überhänge, Rotationen, Passung. |
| `flash_pack` | Mehrere Teile auf einem Bett: Layout inklusive Brim-Rand, Koordinaten und Multi-Objekt-.3MF. |
| `flash_advise` | Personalisierter Plan und fertiger `flash_slice`-Aufruf. |
| `flash_slice` | Slicen zu G-code mit Verifikation; schreibt den Druck in die Memory. |
| `flash_info` | Analysiert eine vorhandene `.gcode`. |
| `flash_memory` | Anzeigen/Setzen/Lernen/Feedback/Löschen/Export/Import der lokalen Memory. |

## Memory und Personalisierung

Die Memory liegt in `~/.flashforge-mcp/memory.json` (`FLASHFORGE_MCP_HOME` ändert den Pfad; `FLASHFORGE_MCP_NO_MEMORY=1` deaktiviert das Schreiben). Nichts wird an Server gesendet.

- Merkt Standardmaschine, Material, Qualität, Stützen, Brim, Infill und Betttyp.
- Lernt Gewohnheiten pro Drucker und wiederholte Overrides (z. B. `supportTopZDistance=0.3`).
- Merkt übliche Temperaturen je Material.
- Protokolliert Zeit, Gramm, Stützen, Brim, Orientierung und Warnungen jedes Drucks.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` speichert Fehler und Korrektur; danach wird sie automatisch angewendet.

## Lizenz

[MIT](LICENSE) © 2026 ildargiv
