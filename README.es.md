# FlashForge MCP — agente de IA para impresión 3D (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

Servidor MCP que permite a un agente de IA preparar y laminar modelos 3D para impresoras **FlashForge**: elegir orientación, soportes, brim, material y temperaturas, y producir un `.gcode` listo para imprimir. Usa la CLI de **Flash Studio** (el fork de OrcaSlicer incluido con FlashForge), así que el laminado es local y reproducible.

Pídele al agente: *«laminar este soporte para mi AD5X en PETG, soportes automáticos y comprobar que cabe»* — y obtienes el archivo con un resumen, no una docena de clics en la GUI.

> **En resumen**
> - Servidor MCP (stdio, JSON-RPC 2.0), sin dependencias npm, Node.js 18+.
> - STL / 3MF / OBJ → G-code con orientación, soportes y adherencia basadas en geometría.
> - Aprende tu impresora, material y hábitos de configuración, y los aplica la próxima vez.
> - Impresoras: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (incl. HF).
> - Clientes: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf.

## Funciones

- **Análisis geométrico antes de laminar** — tamaño, volumen, área, contacto con la cama, área de voladizos y cinco orientaciones alternativas con comprobación de ajuste.
- **Orientación automática** — gira solo cuando elimina voladizos o hace que el modelo quepa (`--orient 1`).
- **Soportes automáticos** — tree/organic solo cuando el voladizo es real, con holguras según material (PETG 0.26 mm, PLA 0.18 mm).
- **Brim automático** — borde exterior para piezas altas y estrechas o con poco contacto.
- **Materiales** — `pla`, `petg`, `abs`, `asa`, `tpu`: perfil, temperaturas de boquilla/cama y holgura de soporte.
- **Ajustes finos** — estilo/ángulo de soportes, capas de interfaz, separación XY, patrón de base, raft, fuzzy skin, ventilador, velocidad de la primera capa.
- **Verificación** — tras laminar compara lo solicitado con el G-code real y avisa si el slicer cambió algo.
- **Toda la gama** — máquinas, procesos y filamentos se resuelven por `compatible_printers`, con nombres cortos: `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`.
- **Multimaterial** — hasta 4 filamentos en AD5X/Guider 4 (IFS), 4 cabezales en Creator 5, 2 en Guider 3 Ultra.
- **Fallback 3MF** — si la CLI rechaza un contenedor nuevo, el servidor extrae la malla y lamina un STL.

## Impresoras compatibles

| Familia | Volumen, mm | Boquillas | Notas |
|---|---|---|---|
| **AD5X** (predeterminada) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 bobinas, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | un material; Pro cerrada |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | un material |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | cama compacta cerrada |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 cabezales independientes |
| Guider 2s | 280 × 250 × 300 | 0.4 | cerrada, perfiles PLA |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 cabezales, cámara alta |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, cabezales de alto flujo |

## Instalación

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Requiere Node.js 18+ y Flash Studio instalado (incluye la CLI y los perfiles). Ruta por defecto:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; se puede cambiar con `FLASHSTUDIO_BIN` y `FLASHSTUDIO_PROFILES`.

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

## Herramientas

| Herramienta | Uso |
|---|---|
| `flash_profiles` | Lista máquinas (con volumen), procesos y filamentos. `filter` filtra. |
| `flash_printer` | Especificaciones, perfiles compatibles, rango de temperatura e historial aprendido. |
| `flash_analyze` | Informe geométrico: tamaño, volumen, contacto, voladizos, rotaciones, ajuste. |
| `flash_pack` | Varias piezas en una plataforma: disposición con el borde de brim, coordenadas y `.3mf` multi-objeto. |
| `flash_advise` | Plan personalizado y llamada `flash_slice` lista para pegar. |
| `flash_slice` | Laminado a G-code con verificación; registra la impresión en memoria. |
| `flash_info` | Analiza un `.gcode` existente. |
| `flash_memory` | Ver/ajustar/aprender/feedback/borrar/exportar/importar la memoria local. |

## Memoria y personalización

La memoria se guarda en `~/.flashforge-mcp/memory.json` (`FLASHFORGE_MCP_HOME` la cambia; `FLASHFORGE_MCP_NO_MEMORY=1` desactiva la escritura). No se envía nada a ningún servidor.

- Recuerda máquina, material, calidad, soportes, brim, relleno y tipo de cama.
- Aprende hábitos por impresora y valores repetidos (por ejemplo `supportTopZDistance=0.3`).
- Recuerda temperaturas habituales de cada material.
- Registra tiempo, gramos, soportes, brim, orientación y avisos de cada impresión.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` guarda el fallo y la corrección, que se aplica después.

## Licencia

[MIT](LICENSE) © 2026 ildargiv
