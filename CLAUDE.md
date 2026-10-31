# Hasat

Local-first web scraper: MV3 Chrome extension (`extension/`), daemon + MCP server (`daemon/`, CLI `daemon/dist/cli.mjs`) and an agent skill (`skill/`). The shared protocol lives in `shared/src` and is bundled into both, not built on its own. README.md is the main reference.

## Commands

- `npm run build` — extension → `extension/dist` (load unpacked), daemon → `daemon/dist/cli.mjs`
- `npm run typecheck`
- `npm test` — Vitest unit (`extension/test/**` in jsdom, `daemon/test/**` in node)
- `npm run test:e2e` — builds, then runs `daemon/e2e/*.e2e.test.ts` against an offline fixture site
- `npm run test:parity` — needs the network; manual only

There is no CI. Before calling a change done: `typecheck` + `test`, plus `test:e2e` when daemon or extension behaviour changed.

## Rules

- **The user's live Hasat MCP runs this checkout's `daemon/dist`.** A build in the main checkout changes what their other sessions run. Work in a worktree; build main only when going live (`/ship`).
- **Never touch the real `~/.hasat` or port 7878** in tests or CLI runs: set `HOME` and `TMPDIR` to the session scratchpad, `PLAYWRIGHT_BROWSERS_PATH=~/Library/Caches/ms-playwright`, and a non-7878 `HASAT_PORT`.
- **rtk hides vitest results** ("PASS (0) FAIL (0)"): run `rtk proxy npx vitest run …` and `rtk proxy npm run test:e2e`. Tell subagents the same, together with the scratch HOME rule.
- Known flaky: contacts "stops at 100 pages" and `tools.test.tsx` "List". Rerun once; a rerun is not a fix.
- `daemon/test/skill.test.ts` checks `skill/SKILL.md` against `TOOLS` and the recipe schema: change the skill with the tools.
- `config.json` is read only when the daemon starts.
- Evals and live checks run through session subagents; never ask for a claude CLI login or an API key. For an isolated live check use `daemon/eval/call.ts` with a scratch `state.json` (`{"home": …, "port": 19777}`).
- curl and inline `fetch(` in Bash are blocked by the context-mode hook: put HTTP checks in a script file.

## Conventions

TypeScript strict, ESM, Node ≥ 22.13, React 18 for extension UI. No ESLint/Prettier. Commits: `type(scope): prose` (feat | fix | docs; scopes daemon, ext, shared) with a `Co-Authored-By` trailer. PRs are merged with merge commits. Env vars: `HASAT_HOME`, `HASAT_PORT`, `HASAT_EXTENSION` (old `SCRAPER61_*` names still work).

Specs, plans and spikes: `docs/superpowers/{specs,plans,spikes}/`. Reverse-engineering notes: `docs/research/`.

## Going live

Use the `/ship` skill (`.claude/skills/ship/`): gates → PR → merge → build main → daemon / extension / skill refresh → one live scrape.
