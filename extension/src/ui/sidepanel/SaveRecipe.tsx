import { useState } from "react";
import type { Recipe } from "@scraper61/shared";
import { daemonCall, daemonConnected, downloadRecipe } from "../daemon";
import { errMsg } from "../shared";

/** What a tool contributes to a recipe; name, key, schedule and id are filled in here. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;

/** Saves to the daemon when connected (name, optional cron schedule, key column), otherwise downloads a .recipe.json file. */
export function SaveRecipe({ draft, columns, defaultName }: { draft: () => RecipeDraft | null; columns: string[]; defaultName: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cron, setCron] = useState("");
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function save() {
    const d = draft();
    if (!d) return setErr("Select what to extract first.");
    setErr("");
    const recipe: Recipe = {
      kind: "scraper61/recipe",
      schemaVersion: 1,
      id: `rcp_${crypto.randomUUID()}`,
      name: name.trim() || defaultName,
      ...d,
      ...(key ? { key } : {}),
      ...(cron.trim() ? { schedule: { cron: cron.trim(), enabled: true } } : {}),
    };
    try {
      if (await daemonConnected()) {
        await daemonCall("save_recipe", recipe);
        setMsg(`Saved “${recipe.name}” — see RECIPES.`);
      } else {
        downloadRecipe(recipe);
        setMsg("Not connected to the daemon: downloaded a .recipe.json file instead (import it in RECIPES once paired).");
      }
      setOpen(false);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (!open)
    return (
      <>
        <button
          onClick={() => {
            setName(defaultName);
            setMsg("");
            setOpen(true);
          }}
        >
          Save as recipe
        </button>
        {msg && <div className="muted">{msg}</div>}
      </>
    );
  return (
    <div className="card">
      <input placeholder="Recipe name" value={name} onChange={(e) => setName(e.target.value)} />
      <input placeholder="Schedule (cron, optional) — e.g. 0 8 * * *" value={cron} onChange={(e) => setCron(e.target.value)} />
      <select value={key} onChange={(e) => setKey(e.target.value)}>
        <option value="">Key column for diffs (optional)</option>
        {columns.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      {err && <div className="error">{err}</div>}
      <div className="row">
        <button className="primary" onClick={() => void save()}>
          Save
        </button>
        <button onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}
