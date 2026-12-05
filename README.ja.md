# FlashForge MCP — 3Dプリント向けAIエージェント（Flash Studio / OrcaSlicer）

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCPサーバーです。AIエージェントが **FlashForge** プリンター向けに3Dモデルを準備し、スライスできます。向き、サポート、ブリム、材料、温度を選び、印刷可能な `.gcode` を出力します。**Flash Studio** のCLI（FlashForgeに同梱されたOrcaSlicerのフォーク）を使うため、スライスはローカルで再現性があります。

エージェントにこう話せます：*「このブラケットをAD5XでPETG、サポート自動、入るか確認してスライスして」* — GUIで何度もクリックする代わりに、ファイルと印刷概要が返ります。

> **概要**
> - MCPサーバー（stdio、JSON-RPC 2.0）、npm依存なし、Node.js 18+。
> - STL / 3MF / OBJ → G-code。形状に基づく向き、サポート、密着を自動決定。
> - プリンター、材料、設定の癖を学習し、次回のスライスに自動適用。
> - プリンター：AD5X、Adventurer 5M / 5M Pro / A5 / 3、Creator 5 / 5 Pro、Guider 2s / 3 Ultra / 4 / 4 Pro（HF含む）。
> - クライアント：Claude Desktop、Claude Code、ChatGPT/Codex、Cursor、OpenCode、Cline、Windsurf。

## 機能

- **スライス前の形状解析** — サイズ、体積、表面積、ベッド接触面積、オーバーハング面積、5つの代替向きと収まるかの確認。
- **自動向き** — オーバーハングが大きく減る、またはモデルが収まる場合だけ回転（`--orient 1`）。
- **自動サポート** — 実際のオーバーハングがある場合だけ tree/organic。材料別ギャップ（PETG 0.26 mm、PLA 0.18 mm）。
- **自動ブリム** — 高く細い部品や接触面積が小さい部品に外側ブリム。
- **材料プリセット** — `pla`、`petg`、`abs`、`asa`、`tpu`：プロファイル、ノズル/ベッド温度、サポートギャップ。
- **細かい上書き** — サポート形式/角度、インターフェース層、XY間隔、ベースパターン、raft、fuzzy skin、ファン、初層速度。
- **スライス後の検証** — 要求した設定と実際のG-codeを比較し、スライサーが変更した場合は警告。
- **全ラインナップ** — 機種・プロセス・フィラメントを `compatible_printers` で解決。短名 `"Creator 5"`、`"Guider4 HF"`、`"AD5M"`。
- **多材料** — AD5X/Guider 4のIFSで最大4フィラメント、Creator 5で4ホットエンド、Guider 3 Ultraで2。
- **3MFフォールバック** — CLIが新しい3MFコンテナを拒否した場合、メッシュを抽出してSTLをスライス。

## 対応プリンター

| ファミリー | ビルド体積, mm | ノズル | 特徴 |
|---|---|---|---|
| **AD5X**（既定） | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4スプール、PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | 単一材料；Proは密閉 |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | 単一材料 |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | 小型密閉ベッド |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4独立ホットエンド |
| Guider 2s | 280 × 250 × 300 | 0.4 | 密閉、PLA向けプロファイル |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2ホットエンド、高いチャンバー |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS、高流量ホットエンド |

## インストール

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Node.js 18+ と Flash Studio（CLIとプロファイル同梱）が必要です。既定パス：
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`。`FLASHSTUDIO_BIN` と `FLASHSTUDIO_PROFILES` で変更できます。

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

## ツール

| ツール | 用途 |
|---|---|
| `flash_profiles` | 機種（体積付き）、プロセス、フィラメント一覧。`filter` で絞り込み。 |
| `flash_printer` | プリンター仕様、対応プロファイル、温度範囲、学習した使用履歴。 |
| `flash_analyze` | 形状レポート：サイズ、体積、接触、オーバーハング、回転、収まるか。 |
| `flash_pack` | 複数のパーツを1枚に配置：brim を含めた座標とマルチオブジェクト 3MF を出力。 |
| `flash_advise` | 個別化された印刷計画と、そのまま貼れる `flash_slice` 呼び出し。 |
| `flash_slice` | G-codeへスライス、検証付き。時間、層、フィラメント、サポート、警告を返し、メモリに記録。 |
| `flash_info` | 既存の `.gcode` を解析。 |
| `flash_memory` | ローカルメモリの表示/設定/学習/フィードバック/削除/エクスポート/インポート。 |

## メモリと個別化

メモリは `~/.flashforge-mcp/memory.json`（`FLASHFORGE_MCP_HOME` で変更、`FLASHFORGE_MCP_NO_MEMORY=1` で書き込み無効）。外部へ送信しません。

- 既定の機種、材料、品質、サポート、ブリム、インフィル、ベッド種別を記憶。
- プリンター別の癖と繰り返しの上書き（例 `supportTopZDistance=0.3`）を学習。
- 材料ごとの常用温度を記憶。
- 各印刷の時間、グラム、サポート、ブリム、向き、警告を記録。
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` で失敗と修正を記録し、以後自動適用。

## ライセンス

[MIT](LICENSE) © 2026 ildargiv
