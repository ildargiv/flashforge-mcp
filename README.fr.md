# FlashForge MCP — agent IA pour l'impression 3D (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

Serveur MCP qui permet à un agent IA de préparer et de slicer des modèles 3D pour les imprimantes **FlashForge** : orientation, supports, brim, matériau et températures, puis un `.gcode` prêt à imprimer. Il utilise la CLI de **Flash Studio** (le fork d'OrcaSlicer fourni avec FlashForge), donc le slicing reste local et reproductible.

Demandez à l'agent : *« slice ce support pour mon AD5X en PETG, supports automatiques, et vérifie qu'il tient »* — vous obtenez le fichier et un résumé, pas une dizaine de clics dans l'interface.

> **En bref**
> - Serveur MCP (stdio, JSON-RPC 2.0), sans dépendances npm, Node.js 18+.
> - STL / 3MF / OBJ → G-code avec orientation, supports et adhérence basés sur la géométrie.
> - Apprend votre imprimante, votre matériau et vos habitudes de réglage, puis les applique.
> - Imprimantes : AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (y compris HF).
> - Clients : Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf.

## Fonctions

- **Analyse géométrique avant le slicing** — taille, volume, surface, contact avec le plateau, surface de surplombs, cinq orientations alternatives et vérification du gabarit.
- **Orientation automatique** — rotation seulement si elle supprime les surplombs ou fait tenir le modèle (`--orient 1`).
- **Supports automatiques** — tree/organic uniquement quand le surplomb est réel, avec des écarts selon le matériau (PETG 0.26 mm, PLA 0.18 mm).
- **Brim automatique** — bord extérieur pour les pièces hautes et étroites ou à faible contact.
- **Matériaux** — `pla`, `petg`, `abs`, `asa`, `tpu` : profil, températures buse/plateau et écart de support.
- **Réglages fins** — style/angle des supports, couches d'interface, distance XY, motif de base, raft, fuzzy skin, ventilateur, vitesse de la première couche.
- **Vérification** — après le slicing, les réglages demandés sont comparés au G-code réel ; les substitutions sont signalées.
- **Toute la gamme** — machines, processus et filaments résolus via `compatible_printers`, avec des noms courts : `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`.
- **Multimatériau** — jusqu'à 4 filaments sur AD5X/Guider 4 (IFS), 4 hotends sur Creator 5, 2 sur Guider 3 Ultra.
- **Fallback 3MF** — si la CLI refuse un conteneur récent, le serveur extrait la mesh et slice un STL.

## Imprimantes compatibles

| Famille | Volume, mm | Buses | Notes |
|---|---|---|---|
| **AD5X** (par défaut) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 bobines, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | un matériau ; Pro fermée |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | un matériau |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | petit plateau fermé |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 hotends indépendants |
| Guider 2s | 280 × 250 × 300 | 0.4 | fermée, profils PLA |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotends, chambre haute |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, hotends haut débit |

## Installation

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Requiert Node.js 18+ et Flash Studio installé (CLI et profils). Chemin par défaut :
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe` ; modifiable avec `FLASHSTUDIO_BIN` et `FLASHSTUDIO_PROFILES`.

Claude Desktop / Cursor :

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

OpenCode :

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

## Outils

| Outil | Usage |
|---|---|
| `flash_profiles` | Liste machines (avec volume), processus et filaments ; `filter` filtre. |
| `flash_printer` | Spécifications, profils compatibles, plage de température, historique appris. |
| `flash_analyze` | Rapport géométrique : taille, volume, contact, surplombs, rotations, gabarit. |
| `flash_pack` | Plusieurs pièces sur le plateau : placement (brim compris), coordonnées et .3MF multi-objets. |
| `flash_advise` | Plan personnalisé et appel `flash_slice` prêt à coller. |
| `flash_slice` | Slicing vers G-code avec vérification ; enregistre l'impression en mémoire. |
| `flash_info` | Analyse un `.gcode` existant. |
| `flash_memory` | Voir/régler/apprendre/feedback/effacer/exporter/importer la mémoire locale. |

## Mémoire et personnalisation

La mémoire est dans `~/.flashforge-mcp/memory.json` (`FLASHFORGE_MCP_HOME` change le dossier ; `FLASHFORGE_MCP_NO_MEMORY=1` désactive l'écriture). Rien n'est envoyé à un serveur.

- Retient la machine, le matériau, la qualité, les supports, le brim, l'infill et le type de plateau.
- Apprend les habitudes par imprimante et les overrides répétés (ex. `supportTopZDistance=0.3`).
- Retient les températures habituelles de chaque matériau.
- Journalise temps, grammes, supports, brim, orientation et avertissements de chaque impression.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` enregistre l'échec et la correction, appliquée ensuite.

## Licence

[MIT](LICENSE) © 2026 ildargiv
