# FlashForge MCP — 3D 打印 AI 智能体（Flash Studio / OrcaSlicer）

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCP 服务器，让 AI 智能体为 **FlashForge** 打印机准备并切片 3D 模型：选择方向、支撑、边缘（brim）、材料和温度，然后输出可直接打印的 `.gcode`。它调用 **Flash Studio** CLI（FlashForge 附带的 OrcaSlicer 分支），因此切片在本地完成，结果与桌面程序一致。

对智能体说：*“把这个支架按 PETG 为我的 AD5X 切片，自动支撑，并检查是否放得下”* — 你会得到切片文件和打印摘要，而不是在 GUI 里点十几次。

> **概览**
> - MCP 服务器（stdio、JSON-RPC 2.0），零 npm 依赖，Node.js 18+。
> - STL / 3MF / OBJ → G-code，自动分析几何、方向、支撑和附着。
> - 会学习你的打印机、材料和设置习惯，并在下一次切片时自动应用。
> - 打印机：AD5X、Adventurer 5M / 5M Pro / A5 / 3，Creator 5 / 5 Pro，Guider 2s / 3 Ultra / 4 / 4 Pro（含 HF）。
> - 客户端：Claude Desktop、Claude Code、ChatGPT/Codex、Cursor、OpenCode、Cline、Windsurf。

## 功能

- **切片前几何分析** — 尺寸、体积、表面积、热床接触面积、悬垂面积，以及 5 种旋转方向和是否放得下的检查。
- **自动方向** — 只有在悬垂明显减少或模型放不下时才旋转（`--orient 1`）。
- **自动支撑** — 只有在悬垂真实存在时才启用 tree/organic，并按材料设置间隙（PETG 0.26 mm，PLA 0.18 mm）。
- **自动边缘** — 为高而窄的零件或接触面积小的零件添加外边缘。
- **材料预设** — `pla`、`petg`、`abs`、`asa`、`tpu` 设置正确的配置、喷嘴/热床温度和支撑间隙。
- **细粒度覆盖** — 支撑样式、角度、界面层、XY 间距、底座图案、raft、fuzzy skin、风扇、首层速度。
- **切片后校验** — 服务器把请求的设置与实际 G-code 比较，若切片器替换了某项会给出警告。
- **全系列打印机** — 按 `compatible_printers` 匹配机器、流程和材料，可用短名：`"Creator 5"`、`"Guider4 HF"`、`"AD5M"`。
- **多材料** — AD5X/Guider 4 的 IFS 最多 4 卷；Creator 5 有 4 个热端；Guider 3 Ultra 有 2 个。
- **3MF 回退** — 若 CLI 拒绝较新的 3MF 容器，服务器会自己提取网格并切片 STL。

## 支持的打印机

| 系列 | 打印尺寸, mm | 喷嘴 | 说明 |
|---|---|---|---|
| **AD5X**（默认） | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 卷，PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | 单材料；Pro 封闭 |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | 单材料 |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | 小型封闭热床 |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 个独立热端 |
| Guider 2s | 280 × 250 × 300 | 0.4 | 封闭，PLA 配置为主 |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 个热端，高腔体 |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS，高流量热端 |

## 安装

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

需要 Node.js 18+ 和已安装的 Flash Studio（自带 CLI 和打印机配置）。默认路径：
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`，可用 `FLASHSTUDIO_BIN` 和 `FLASHSTUDIO_PROFILES` 覆盖。

Claude Desktop / Cursor：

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

OpenCode：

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

## 工具

| 工具 | 用途 |
|---|---|
| `flash_profiles` | 列出机器（含尺寸）、流程和材料。`filter` 过滤。 |
| `flash_printer` | 打印机规格、兼容配置、温度范围、已学习的使用记录。 |
| `flash_analyze` | 几何报告：尺寸、体积、接触、悬垂、旋转、是否放得下。 |
| `flash_pack` | 多零件排版：计入 brim 占位，给出坐标并输出多对象 3MF。 |
| `flash_advise` | 个性化打印方案和可直接粘贴的 `flash_slice` 调用。 |
| `flash_slice` | 切片为 G-code，返回时间、层数、耗材、支撑、警告，并写入记忆。 |
| `flash_info` | 解析已有 `.gcode`。 |
| `flash_memory` | 查看/设置/学习/反馈/删除/导出/导入本地记忆。 |

## 记忆与个性化

记忆保存在 `~/.flashforge-mcp/memory.json`（可用 `FLASHFORGE_MCP_HOME` 覆盖；`FLASHFORGE_MCP_NO_MEMORY=1` 关闭写入）。不上传任何数据。

- 记住默认机器、材料、质量、支撑、边缘、填充、热床类型。
- 记住每个打印机的习惯和重复覆盖值（例如 `supportTopZDistance=0.3`）。
- 记住材料的常用温度。
- 记录每次打印的时间、克数、支撑、边缘、方向和警告。
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` 记录失败和修正，之后自动应用。

## 许可

[MIT](LICENSE) © 2026 ildargiv
