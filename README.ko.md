# FlashForge MCP — 3D 프린팅을 위한 AI 에이전트 (Flash Studio / OrcaSlicer)

[English](README.md) · [Русский](README.ru.md) · [中文](README.zh.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português](README.pt.md) · [日本語](README.ja.md) · [हिन्दी](README.hi.md) · [Bahasa Indonesia](README.id.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [한국어](README.ko.md) · [فارسی](README.fa.md)

MCP 서버로 AI 에이전트가 **FlashForge** 프린터용 3D 모델을 준비하고 슬라이스할 수 있습니다: 방향, 서포트, 브림, 재료, 온도를 선택해 바로 인쇄 가능한 `.gcode`를 만듭니다. **Flash Studio** CLI(FlashForge에 포함된 OrcaSlicer 포크)를 사용하므로 슬라이싱은 로컬에서 재현 가능합니다.

에이전트에게 말하세요: *"이 브래킷을 내 AD5X용 PETG로 슬라이스하고, 자동 서포트, 잘 맞는지 확인해"* — GUI에서 수십 번 클릭하는 대신 파일과 인쇄 요약을 받습니다.

> **한눈에**
> - MCP 서버(stdio, JSON-RPC 2.0), npm 의존성 없음, Node.js 18+.
> - STL / 3MF / OBJ → G-code, 형상 기반 방향·서포트·접착.
> - 프린터, 재료, 설정 습관을 학습해 다음 슬라이스에 자동 적용.
> - 프린터: AD5X, Adventurer 5M / 5M Pro / A5 / 3, Creator 5 / 5 Pro, Guider 2s / 3 Ultra / 4 / 4 Pro (HF 포함).
> - 클라이언트: Claude Desktop, Claude Code, ChatGPT/Codex, Cursor, OpenCode, Cline, Windsurf.

## 기능

- **슬라이스 전 형상 분석** — 크기, 부피, 표면적, 베드 접촉, 오버행 면적, 5가지 대안 방향과 적합성 검사.
- **자동 방향** — 오버행이 크게 줄거나 모델이 맞을 때만 회전(`--orient 1`).
- **자동 서포트** — 실제 오버행이 있을 때만 tree/organic, 재료별 간격(PETG 0.26 mm, PLA 0.18 mm).
- **자동 브림** — 높고 얇거나 접촉이 작은 부품에 외곽 브림.
- **재료 프리셋** — `pla`, `petg`, `abs`, `asa`, `tpu`: 프로파일, 노즐/베드 온도, 서포트 간격.
- **세부 오버라이드** — 서포트 스타일/각도, 인터페이스 레이어, XY 거리, 베이스 패턴, raft, fuzzy skin, 팬, 첫 레이어 속도.
- **슬라이스 후 검증** — 요청 설정과 실제 G-code를 비교하고 변경 시 경고.
- **전체 라인업** — `compatible_printers`로 기계/공정/필라멘트 해석; 짧은 이름 `"Creator 5"`, `"Guider4 HF"`, `"AD5M"`.
- **멀티재료** — AD5X/Guider 4에서 IFS로 4개, Creator 5에서 4개 핫엔드, Guider 3 Ultra에서 2개.
- **3MF 폴백** — CLI가 새 3MF 컨테이너를 거부하면 메시를 추출해 STL로 슬라이스.

## 지원 프린터

| 패밀리 | 빌드 볼륨, mm | 노즐 | 비고 |
|---|---|---|---|
| **AD5X** (기본) | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | IFS 4 스풀, PEI |
| Adventurer 5M / 5M Pro | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | 단일 재료; Pro 밀폐 |
| Adventurer A5 | 220 × 220 × 220 | 0.25 / 0.4 / 0.6 / 0.8 | 단일 재료 |
| Adventurer 3 | 150 × 150 × 150 | 0.4 / 0.6 | 소형 밀폐 베드 |
| Creator 5 / 5 Pro | 256 × 256 × 256 | 0.25 / 0.4 / 0.6 / 0.8 | 4개 독립 핫엔드 |
| Guider 2s | 280 × 250 × 300 | 0.4 | 밀폐, PLA 프로파일 |
| Guider 3 Ultra | 300 × 330 × 600 | 0.4 / 0.6 / 0.8 | 2개 핫엔드, 높은 챔버 |
| Guider 4 / 4 Pro | 300 × 300 × 300 | 0.4 / 0.6 / 0.8 + HF | IFS, 고유량 핫엔드 |

## 설치

```bash
git clone https://github.com/ildargiv/flashforge-mcp.git
cd flashforge-mcp
node smoke.mjs flash_profiles
```

Node.js 18+와 Flash Studio(CLI + 프로파일)가 필요합니다. 기본 경로:
`C:\Program Files\Flashforge\Flash Studio Desktop\flash studio.exe`; `FLASHSTUDIO_BIN`과 `FLASHSTUDIO_PROFILES`로 변경.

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

## 도구

| 도구 | 용도 |
|---|---|
| `flash_profiles` | 기계(볼륨 포함), 공정, 필라멘트 목록; `filter` |
| `flash_printer` | 프린터 사양, 호환 프로파일, 온도 범위, 학습된 사용 이력 |
| `flash_analyze` | 형상 보고서: 크기, 부피, 접촉, 오버행, 회전, 적합성 |
| `flash_pack` | 여러 부품을 한 판에 배치: brim 포함 좌표와 다중 개체 3MF 출력. |
| `flash_advise` | 개인화 인쇄 계획과 바로 붙여넣을 `flash_slice` 호출 |
| `flash_slice` | G-code 슬라이스, 검증; 시간, 레이어, 필라멘트, 서포트, 경고; 메모리에 기록 |
| `flash_info` | 기존 `.gcode` 분석 |
| `flash_memory` | 로컬 메모리 보기/설정/학습/피드백/삭제/내보내기/가져오기 |

## 메모리와 개인화

메모리는 `~/.flashforge-mcp/memory.json`에 저장됩니다(`FLASHFORGE_MCP_HOME`로 경로 변경; `FLASHFORGE_MCP_NO_MEMORY=1`로 쓰기 비활성). 외부로 전송하지 않습니다.

- 기본 기계, 재료, 품질, 서포트, 브림, infill, 베드 타입을 기억.
- 프린터별 습관과 반복 오버라이드(예: `supportTopZDistance=0.3`)를 학습.
- 재료별 일반 온도를 기억.
- 각 인쇄의 시간, 그램, 서포트, 브림, 방향, 경고를 기록.
- `flash_memory { action: "feedback", outcome: "failed", corrections: { "supportTopZDistance": 0.3 } }` — 실패와 수정을 기록하고 이후 자동 적용.

## 라이선스

[MIT](LICENSE) © 2026 ildargiv
