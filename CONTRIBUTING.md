# Contributing

Thanks for taking a look at FlashForge MCP. Issues and pull requests are welcome.

## Before you open a PR

```bash
node --check server.mjs
node --test test/mcp.test.mjs
```

Both must pass. CI runs the same commands on Windows and Linux with Node 20 and 22.

## What is easy to contribute

- **Printer coverage** — a FlashForge family that is not detected correctly. Include the machine profile name and the output of `flash_printer`.
- **Slicer quirks** — a setting that Flash Studio silently ignores or replaces. Include the requested value, the G-code header line and the CLI version.
- **Memory heuristics** — a case where the learned default was wrong. Include the memory file section (`flash_memory action=get section=printers`) and what should have happened.
- **Docs** — clearer wording, new examples, translations.

## Style

- Zero dependencies: Node standard library only.
- Keep tool output short and actionable. The consumer is an AI agent with a limited context window.
- Russian notes are fine inside tool output; code, comments and docs are English.
- Never add telemetry or network calls. The server must work fully offline.

## Reporting a bug

Include:

1. Flash Studio version (`flash studio.exe --version`) and OS.
2. The tool call (redact local paths if needed).
3. The full tool output, especially `Warnings`.
4. If memory is involved: `flash_memory { "action": "get", "section": "printers" }`.
