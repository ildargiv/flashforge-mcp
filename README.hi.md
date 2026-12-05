# FlashForge MCP — 3D प्रिंटिंग के लिए AI एजेंट (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCP सर्वर जो AI एजेंट को **FlashForge** प्रिंटर के लिए 3D मॉडल तैयार और स्लाइस करने देता है: ओरिएंटेशन, सपोर्ट, ब्रिम, मटेरियल और तापमान चुनकर प्रिंट-रेडी `.gcode` बनाता है। यह **Flash Studio** CLI (FlashForge के साथ आया OrcaSlicer फोर्क) का उपयोग करता है, इसलिए स्लाइसिंग लोकल और reproducible रहती है।

एजेंट से कहें: *“यह ब्रैकेट मेरे AD5X के लिए PETG में स्लाइस करो, ऑटो सपोर्ट, और जाँचो कि यह फिट होता है”* — GUI में दर्जनों क्लिक के बजाय फाइल और प्रिंट सारांश मिलता है।

> **एक नज़र में**
> - MCP सर्वर (stdio, JSON-RPC 2.0), कोई npm निर्भरता नहीं, Node.js 18+।
> - STL / 3MF / OBJ → G-code, ज्यामिति-आधारित ओरिएंटेशन, सपोर्ट और adhesion।
> - आपके प्रिंटर, मटेरियल और सेटिंग की आदतें सीखता है और अगली बार लागू करता है।
> - प्रिंटर: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (HF सहित)।
> - क्लाइंट: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf।

## विशेषताएँ

- **स्लाइस से पहले ज्यामिति विश्लेषण** — आकार, आयतन, सतह क्षेत्र, बेड संपर्क, overhang क्षेत्र, पाँच वैकल्पिक ओरिएंटेशन और फिट जाँच।
- **ऑटो ओरिएंटेशन** — केवल तब घुमाता है जब overhang तेज़ी से घटे या मॉडल फिट हो जाए (`--orient 1`)।
- **ऑटो सपोर्ट** — tree/organic केवल वास्तविक overhang पर, मटेरियल-अनुसार gap (PETG 0.26 mm, PLA 0.18 mm)।
- **ऑटो ब्रिम** — ऊँचे/पतले या कम संपर्क वाले हिस्सों के लिए बाहरी ब्रिम।
- **मटेरियल प्रीसेट** — `pla`, `petg`, `abs`, `asa`, `tpu`: प्रोफाइल, नोज़ल/बेड तापमान, सपोर्ट gap।
- **बारीक ओवरराइड** — सपोर्ट स्टाइल/एंगल, इंटरफेस लेयर, XY दूरी, बेस पैटर्न, raft, fuzzy skin, फैन, पहली लेयर की गति।
- **स्लाइस के बाद सत्यापन** — माँगी गई सेटिंग्स की तुलना वास्तविक G-code से, बदलाव पर चेतावनी।
- **पूरी लाइनअप** — मशीन/प्रोसेस/फिलामेंट `compatible_printers` से हल होते हैं; छोटे नाम `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`।
- **मल्टीमटेरियल** — AD5X/Guider 4 पर IFS से 4 फिलामेंट, Creator 5 पर 4 हॉटएंड, Guider 3 Ultra पर 2।
- **3MF फॉलबैक** — CLI नया 3MF कंटेनर अस्वीकार करे तो सर्वर मेश निकालकर STL स्लाइस करता है।

## समर्थित प्रिंटर

| फैमिली | बिल्ड वॉल्यूम, mm | नोज़ल | नोट |
|---|---|---|---|
| **AD5X** (डिफ़ॉल्ट) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 स्पूल, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | एक मटेरियल; Pro बंद |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | एक मटेरियल |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | छोटा बंद बेड |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4 स्वतंत्र हॉटएंड |
| Guider 2s | 280 × 250 × 300 | 0.4 | बंद, PLA प्रोफाइल |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2 हॉटएंड, ऊँचा चैंबर |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, हाई-फ्लो हॉटएंड |

## इंस्टॉल

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Node.js 18+ और Flash Studio (CLI + प्रोफाइल) आवश्यक। डिफ़ॉल्ट पथ:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; `FLASHSTUDIO_BIN` और `FLASHSTUDIO_PROFILES` से बदलें।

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

## टूल

| टूल | उपयोग |
|---|---|
| `flash_profiles` | मशीन (वॉल्यूम सहित), प्रोसेस, फिलामेंट सूची; `filter` |
| `flash_printer` | प्रिंटर स्पेक, संगत प्रोफाइल, तापमान सीमा, सीखा हुआ उपयोग |
| `flash_analyze` | ज्यामिति रिपोर्ट: आकार, आयतन, संपर्क, overhang, रोटेशन, फिट |
| `flash_pack` | एक ही बेड पर कई पार्ट्स: ब्रिम सहित लेआउट, निर्देशांक, मल्टी-ऑब्जेक्ट 3MF. |
| `flash_advise` | व्यक्तिगत प्रिंट प्लान और तैयार `flash_slice` कॉल |
| `flash_slice` | G-code स्लाइस, सत्यापन; समय, लेयर, फिलामेंट, सपोर्ट, चेतावनी; मेमोरी में दर्ज |
| `flash_info` | मौजूदा `.gcode` का विश्लेषण |
| `flash_memory` | लोकल मेमोरी देखें/सेट/सीखें/feedback/हटाएँ/export/import |

## मेमोरी और व्यक्तिगत सलाह

मेमोरी `~/.flashforge-mcp/memory.json` में (`FLASHFORGE_MCP_HOME` से बदलें; `FLASHFORGE_MCP_NO_MEMORY=1` से लेखन बंद)। कुछ भी बाहर नहीं भेजा जाता।

- डिफ़ॉल्ट मशीन, मटेरियल, क्वालिटी, सपोर्ट, ब्रिम, infill, बेड टाइप याद रखता है।
- प्रिंटर-वार आदतें और दोहराए गए overrides (जैसे `supportTopZDistance=0.3`) सीखता है।
- मटेरियल के सामान्य तापमान याद रखता है।
- हर प्रिंट का समय, ग्राम, सपोर्ट, ब्रिम, ओरिएंटेशन और चेतावनी दर्ज करता है।
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` — विफलता और सुधार दर्ज, फिर स्वतः लागू।

## लाइसेंस

[MIT](LICENSE) © 2026 ildargiv
