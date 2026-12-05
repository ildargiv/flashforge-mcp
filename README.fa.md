# FlashForge MCP — عامل هوش مصنوعی برای چاپ سه‌بعدی (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

سرور MCP که به عامل هوش مصنوعی اجازه می‌دهد مدل سه‌بعدی را برای چاپگرهای **FlashForge** آماده و اسلایس کند: جهت‌گیری، ساپورت، بریم، متریال و دما را انتخاب می‌کند و یک `.gcode` آماده چاپ می‌سازد. از CLI **Flash Studio** (فورک OrcaSlicer همراه FlashForge) استفاده می‌کند، بنابراین اسلایس محلی و قابل تکرار است.

به عامل بگویید: *«این براکت را برای AD5X من با PETG اسلایس کن، ساپورت خودکار، و بررسی کن که جا می‌شود»* — به‌جای ده‌ها کلیک در GUI، فایل و خلاصه چاپ می‌گیرید.

> **در یک نگاه**
> - سرور MCP (stdio, JSON-RPC 2.0)، بدون وابستگی npm، Node.js 18+.
> - STL / 3MF / OBJ → G-code با جهت‌گیری، ساپورت و چسبندگی مبتنی بر هندسه.
> - چاپگر، متریال و عادت‌های تنظیم شما را می‌آموزد و دفعه بعد اعمال می‌کند.
> - چاپگرها: AD5X، Adventurer 5M / 5M Pro / A5 / 3، Creator 5 / 5 Pro، Guider 2s / 3 Ultra / 4 / 4 Pro (شامل HF).
> - کلاینت‌ها: Claude Desktop، Claude Code، ChatGPT/Codex، Cursor، OpenCode، Cline، Windsurf.

## ویژگی‌ها

- **تحلیل هندسی قبل از اسلایس** — اندازه، حجم، سطح، تماس با بستر، مساحت overhang، پنج جهت‌گیری جایگزین و بررسی جا شدن.
- **جهت‌گیری خودکار** — فقط وقتی overhang به‌شدت کاهش می‌یابد یا مدل جا می‌شود می‌چرخاند (`--orient 1`).
- **ساپورت خودکار** — tree/organic فقط با overhang واقعی، فاصله بر اساس متریال (PETG 0.26 mm، PLA 0.18 mm).
- **بریم خودکار** — بریم بیرونی برای قطعات بلند/باریک یا تماس کم.
- **پیش‌تنظیم متریال** — `pla`، `petg`، `abs`، `asa`، `tpu`: پروفایل، دمای نازل/بستر، فاصله ساپورت.
- **تنظیمات دقیق** — سبک/زاویه ساپورت، لایه‌های interface، فاصله XY، الگوی base، raft، fuzzy skin، فن، سرعت لایه اول.
- **تأیید پس از اسلایس** — تنظیمات درخواستی با G-code واقعی مقایسه و تغییرات گزارش می‌شوند.
- **کل خط تولید** — ماشین/فرآیند/فیلامنت با `compatible_printers`؛ نام‌های کوتاه `"Creator 5"`، `"Guider4 HF"`، `"AD5M"`.
- **چند متریال** — تا 4 فیلامنت در AD5X/Guider 4 (IFS)، 4 hotend در Creator 5، 2 در Guider 3 Ultra.
- **fallback 3MF** — اگر CLI ظرف 3MF جدید را رد کند، سرور mesh را استخراج و STL را اسلایس می‌کند.

## چاپگرهای پشتیبانی‌شده

| خانواده | حجم ساخت، mm | نازل | نکته |
|---|---|---|---|
| **AD5X** (پیش‌فرض) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 spool، PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | یک متریال؛ Pro بسته |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | یک متریال |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | بستر بسته کوچک |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 hotend مستقل |
| Guider 2s | 280 × 250 × 300 | 0.4 | بسته، پروفایل PLA |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 hotend، اتاق بلند |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS، hotend پرجریان |

## نصب

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Node.js 18+ و Flash Studio (CLI + پروفایل) لازم است. مسیر پیش‌فرض:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`؛ با `FLASHSTUDIO_BIN` و `FLASHSTUDIO_PROFILES` تغییر دهید.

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

## ابزارها

| ابزار | کاربرد |
|---|---|
| `flash_profiles` | فهرست ماشین (با حجم)، فرآیند، فیلامنت؛ `filter` |
| `flash_printer` | مشخصات چاپگر، پروفایل‌های سازگار، بازه دما، استفاده یادگرفته |
| `flash_analyze` | گزارش هندسی: اندازه، حجم، تماس، overhang، چرخش، جا شدن |
| `flash_pack` | چند قطعه روی یک صفحه: چیدمان با بریم، مختصات و 3MF چند آبجکت. |
| `flash_advise` | برنامه چاپ شخصی و فراخوان `flash_slice` آماده |
| `flash_slice` | اسلایس به G-code با تأیید؛ زمان، لایه، فیلامنت، ساپورت، هشدار؛ ثبت در حافظه |
| `flash_info` | تحلیل `.gcode` موجود |
| `flash_memory` | مشاهده/تنظیم/آموزش/feedback/حذف/export/import حافظه محلی |

## حافظه و شخصی‌سازی

حافظه در `~/.flashforge-mcp/memory.json` (با `FLASHFORGE_MCP_HOME` تغییر مسیر؛ `FLASHFORGE_MCP_NO_MEMORY=1` نوشتن را غیرفعال می‌کند). هیچ داده‌ای بیرون نمی‌رود.

- ماشین، متریال، کیفیت، ساپورت، بریم، infill و نوع بستر را یاد می‌گیرد.
- عادت‌های هر چاپگر و overrideهای تکرارشده (مثل `supportTopZDistance=0.3`) را می‌آموزد.
- دمای معمول هر متریال را یاد می‌گیرد.
- زمان، گرم، ساپورت، بریم، جهت و هشدارهای هر چاپ را ثبت می‌کند.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` — شکست و اصلاح ثبت و بعداً خودکار اعمال می‌شود.

## مجوز

[MIT](LICENSE) © 2026 ildargiv
