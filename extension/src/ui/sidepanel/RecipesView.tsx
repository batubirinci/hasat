import { useEffect, useState } from "react";
import type { Recipe } from "@scraper61/shared";
import { daemonCall, daemonConnected } from "../daemon";
import { errMsg } from "../shared";

type Summary = { id: string; name: string; mode: string; url?: string; schedule?: Recipe["schedule"]; last_run?: { status: string; row_count: number } };
type RunView = { status: string; row_count: number; error?: string; sink_errors?: string[] };

/** Recipes live in the daemon (it runs their schedules): list, run now in this Chrome, toggle the schedule, delete, import. */
export function RecipesView() {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [recipes, setRecipes] = useState<Summary[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null); // delete needs a second click
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    const ok = await daemonConnected();
    setConnected(ok);
    if (ok) setRecipes((await daemonCall<{ recipes: Summary[] }>("list_recipes")).recipes);
  }
  useEffect(() => void load().catch((e: unknown) => setErr(errMsg(e))), []);

  async function act(id: string, fn: () => Promise<string | void>) {
    setBusy(id);
    setErr("");
    setMsg("");
    setArmed(null);
    try {
      const m = await fn();
      if (m) setMsg(m);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  const runNow = (r: Summary) =>
    act(r.id, async () => {
      const v = await daemonCall<RunView>("run_recipe", { id: r.id, browser: "chrome", wait_seconds: 60 });
      const sinks = v.sink_errors?.length ? ` · sink errors: ${v.sink_errors.join("; ")}` : "";
      return `${r.name}: ${v.status}, ${v.row_count} rows${v.error ? ` (${v.error})` : ""}${sinks}`;
    });
  const toggle = (r: Summary) =>
    act(r.id, async () => {
      const { recipe } = await daemonCall<{ recipe: Recipe }>("get_recipe", { id: r.id });
      if (recipe.schedule) await daemonCall("save_recipe", { ...recipe, schedule: { ...recipe.schedule, enabled: !recipe.schedule.enabled } });
    });
  const remove = (r: Summary) =>
    act(r.id, async () => {
      await daemonCall("delete_recipe", { id: r.id });
    });
  const importFile = (f: File) =>
    act("import", async () => {
      const { recipe, warnings } = await daemonCall<{ recipe: Recipe; warnings: string[] }>("import_recipe", { json: await f.text() });
      return `Imported “${recipe.name}”${warnings.length ? ` — ${warnings.join("; ")}` : ""}`;
    });

  if (connected === false)
    return (
      <div className="card">
        <h3>Recipes</h3>
        <p className="muted">Recipes live in the local daemon, which also runs their schedules. Pair it in the DAEMON tab. Without the daemon, “Save as recipe” downloads a .recipe.json file.</p>
      </div>
    );
  return (
    <div className="card">
      <h3>Recipes</h3>
      <label className="button-like">
        <input
          type="file"
          accept=".json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importFile(f);
          }}
        />
        Import .recipe.json (scraper61 or Ultimate Web Scraper)
      </label>
      {connected && recipes.length === 0 && <div className="muted">No recipes yet — use “Save as recipe” in a tool.</div>}
      {recipes.map((r) => (
        <div key={r.id} className="card">
          <b>{r.name}</b>
          <span className="muted">
            {r.mode} · {r.url ?? "URLs given at run time"}
            {r.last_run ? ` · last run: ${r.last_run.status}, ${r.last_run.row_count} rows` : ""}
          </span>
          {r.schedule && (
            <label className="row">
              <input type="checkbox" style={{ width: "auto" }} checked={r.schedule.enabled} disabled={busy !== null} onChange={() => void toggle(r)} />
              Schedule <code>{r.schedule.cron}</code>
            </label>
          )}
          <div className="row">
            <button disabled={busy !== null || !r.url} onClick={() => void runNow(r)}>
              {busy === r.id ? "Running…" : "Run now"}
            </button>
            <button disabled={busy !== null} onClick={() => (armed === r.id ? void remove(r) : setArmed(r.id))}>
              {armed === r.id ? "Confirm delete" : "Delete"}
            </button>
          </div>
        </div>
      ))}
      {msg && <div className="muted">{msg}</div>}
      {err && <div className="error">{err}</div>}
    </div>
  );
}
