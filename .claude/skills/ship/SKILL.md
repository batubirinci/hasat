---
name: ship
description: Use when a Hasat change on a claude/* branch is finished and should be merged and taken live — "canlıya al", "merge et ve canlıya al", "dalı main'e birleştir", "take it live", "ship". Gates → PR → merge → build main → daemon, extension and skill refresh → one live headless scrape.
---

# Hasat: ship (merge + go live)

Invoking this skill is the user's go-ahead to push, open a PR and merge. Still ask before force-push or deleting branches.

## 1. Gates (in the branch worktree)

Prefix only the test commands with a scratch home so nothing touches the real `~/.hasat` or port 7878 (git and gh need the real HOME):

```bash
S="HOME=<scratchpad>/home TMPDIR=<scratchpad>/tmp PLAYWRIGHT_BROWSERS_PATH=$HOME/Library/Caches/ms-playwright"
npm run typecheck
env $S rtk proxy npx vitest run
env $S rtk proxy npm run test:e2e   # when daemon or extension behaviour changed
```

A red gate stops the ship: report it with its output. Known flaky tests (see CLAUDE.md) get one rerun.

## 2. Merge

1. Commit (`type(scope): prose` + `Co-Authored-By`), `git push -u origin HEAD`.
2. `gh pr create` — body: what changed and the gate results; it ends with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
3. `ccd_pr` `get_status` (or `bind_pr`), then `gh pr merge --merge`.

## 3. Go live (main checkout: /Users/batuhan/Desktop/Projeler/Web_Scraper)

1. `git -C <main> rev-list origin/main..main` — other sessions have left unpushed commits on main before: merge them, never drop them. Leave uncommitted files in the main checkout alone.
2. `git -C <main> pull --ff-only origin main`, then `npm run build` in the main checkout.
3. **Daemon-side change:** call Hasat `list_runs`; if nothing is running, `node daemon/dist/cli.mjs stop` (the next MCP call restarts it with the new build). Extension-only change: no stop needed.
4. **Extension changed:** tell the user to reload Hasat at `chrome://extensions`.
5. **Skill changed:** `diff -r <main>/skill ~/.claude/skills/hasat` and copy `skill/` over it (it is a separate copy, not a symlink).
6. **Verify:** one live headless `scrape` that shows the new behaviour. Open sessions keep the old tool schemas until their MCP server reconnects.

## Report

PR link, new main SHA, gate results, and what the user still has to do (reload the extension, reconnect MCP in open sessions).
