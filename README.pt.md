# FlashForge MCP — agente de IA para impressão 3D (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

Servidor MCP que permite a um agente de IA preparar e fatiar modelos 3D para impressoras **FlashForge**: escolher orientação, suportes, brim, material e temperaturas, e produzir um `.gcode` pronto para imprimir. Usa a CLI do **Flash Studio** (o fork do OrcaSlicer incluído com a FlashForge), então o fatiamento é local e reproduzível.

Peça ao agente: *«fatie este suporte para meu AD5X em PETG, suportes automáticos e verifique se cabe»* — você recebe o arquivo e um resumo, em vez de dezenas de cliques na interface.

> **Resumo**
> - Servidor MCP (stdio, JSON-RPC 2.0), sem dependências npm, Node.js 18+.
> - STL / 3MF / OBJ → G-code com orientação, suportes e aderência baseadas na geometria.
> - Aprende sua impressora, material e hábitos de configuração, e os aplica na próxima vez.
> - Impressoras: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (incl. HF).
> - Clientes: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf.

## Recursos

- **Análise geométrica antes de fatiar** — tamanho, volume, área, contato com a mesa, área de balanços e cinco orientações alternativas com verificação de ajuste.
- **Orientação automática** — gira apenas quando reduz balanços ou faz o modelo caber (`--orient 1`).
- **Suportes automáticos** — tree/organic somente quando o balanço é real, com folgas por material (PETG 0.26 mm, PLA 0.18 mm).
- **Brim automático** — borda externa para peças altas e estreitas ou com pouco contato.
- **Materiais** — `pla`, `petg`, `abs`, `asa`, `tpu`: perfil, temperaturas de bico/mesa e folga de suporte.
- **Ajustes finos** — estilo/ângulo de suportes, camadas de interface, distância XY, padrão de base, raft, fuzzy skin, ventoinha, velocidade da primeira camada.
- **Verificação** — após fatiar, compara o pedido com o G-code real e avisa se o fatiador mudou algo.
- **Toda a linha** — máquinas, processos e filamentos resolvidos por `compatible_printers`, com nomes curtos: `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`.
- **Multimaterial** — até 4 filamentos em AD5X/Guider 4 (IFS), 4 hotends em Creator 5, 2 em Guider 3 Ultra.
- **Fallback 3MF** — se a CLI recusar um contêiner novo, o servidor extrai a malha e fatia um STL.

## Impressoras suportadas

| Família | Volume, mm | Bicos | Notas |
|---|---|---|---|
| **AD5X** (padrão) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 spools, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | um material; Pro fechada |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | um material |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | mesa compacta fechada |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 hotends independentes |
| Guider 2s | 280 × 250 × 300 | 0.4 | fechada, perfis PLA |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotends, câmara alta |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, hotends de alto fluxo |

## Instalação

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Requer Node.js 18+ e Flash Studio instalado (CLI e perfis). Caminho padrão:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; alterável com `FLASHSTUDIO_BIN` e `FLASHSTUDIO_PROFILES`.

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

## Ferramentas

| Ferramenta | Uso |
|---|---|
| `flash_profiles` | Lista máquinas (com volume), processos e filamentos; `filter` filtra. |
| `flash_printer` | Especificações, perfis compatíveis, faixa de temperatura, histórico aprendido. |
| `flash_analyze` | Relatório geométrico: tamanho, volume, contato, balanços, rotações, ajuste. |
| `flash_pack` | Várias peças na mesa: disposição com o brim, coordenadas e .3mf multi-objeto. |
| `flash_advise` | Plano personalizado e chamada `flash_slice` pronta para colar. |
| `flash_slice` | Fatiamento para G-code com verificação; registra a impressão na memória. |
| `flash_info` | Analisa um `.gcode` existente. |
| `flash_memory` | Ver/ajustar/aprender/feedback/apagar/exportar/importar a memória local. |

## Memória e personalização

A memória fica em `~/.flashforge-mcp/memory.json` (`FLASHFORGE_MCP_HOME` muda a pasta; `FLASHFORGE_MCP_NO_MEMORY=1` desativa a escrita). Nada é enviado a servidores.

- Lembra máquina, material, qualidade, suportes, brim, infill e tipo de mesa.
- Aprende hábitos por impressora e overrides repetidos (ex. `supportTopZDistance=0.3`).
- Lembra temperaturas usuais de cada material.
- Registra tempo, gramas, suportes, brim, orientação e avisos de cada impressão.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` guarda a falha e a correção, aplicada depois.

## Licença

[MIT](LICENSE) © 2026 ildargiv
