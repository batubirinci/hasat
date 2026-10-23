# Hasat eval — final-recheck

2026-10-23 · commit 425d073 · model claude-sonnet-5-5 · 2 tasks · Claude Code subagents (call.ts → isolated Hasat MCP)

**Offline:** 2/2 correct · Hasat calls 5 · off-Hasat 0 · local 1 · oversize 0 · max response 6631 chars · 843977 tokens · $—

| task | kind | ok | Hasat | off | off tools | local | oversize | max resp | tokens | $ | s | answer |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| join-session | join | ✓ | 4 | 0 |  | 1 | 0 | 6631 | 606795 | — | 33 | lab1/model-1 |
| shapes-counts | shapes | ✓ | 1 | 0 |  | 0 | 0 | 3003 | 237182 | — | 8 | image=12,llm=12,video=6 |
