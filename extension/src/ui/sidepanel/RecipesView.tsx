import { useEffect, useState } from "react";
import type { Recipe } from "@hasat/shared";
import { daemonCall, daemonConnected } from "../daemon";
import { t } from "../i18n";
import type { TableStatus } from "../../db";
import { Button, Card, Chip, EmptyState, FileButton, Toggle } from "../kit";
import { errMsg } from "../shared";

type Summary = { id: string; name: string; mode: string; url?: string; schedule?: Recipe["schedule"]; last_run?: { status: string; row_count: number } };
const STATUSES: string[] = ["running", "completed", "partial", "failed", "cancelled"] satisfies TableStatus[];
/** A daemon run status in the UI language (an unknown one as it came). */
const statusText = (s: string) => (STATUSES.includes(s) ? t(`status.${s as TableStatus}`) : s);

type RunView = { status: string; row_count: number; error?: string; sink_errors?: string[] };

/** Recipes live in the daemon (it runs their schedules): list, run now in this Chrome, toggle the schedule, delete, import. */
export function RecipesView({ onConnections }: { onConnections?: () => void }) {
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
      const sinks = v.sink_errors?.length ? ` · ${t("recipes.sinkErrors", { errors: v.sink_errors.join("; ") })}` : "";
      return `${t("recipes.ran", { name: r.name, status: statusText(v.status), count: v.row_count })}${v.error ? ` (${v.error})` : ""}${sinks}`;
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
      return `${t("recipes.imported", { name: recipe.name })}${warnings.length ? ` — ${warnings.join("; ")}` : ""}`;
    });

  if (connected === null) return <p className="muted">{t("common.loading")}</p>;
  if (!connected)
    return (
      <Card title={t("recipes.title")}>
        <EmptyState
          icon="plug"
          text={t("recipes.needDaemon")}
          action={
            onConnections && (
              <Button icon="plug" onClick={onConnections}>
                {t("more.connections")}
              </Button>
            )
          }
        />
      </Card>
    );
  return (
    <Card
      title={t("recipes.title")}
      actions={
        <FileButton accept=".json" onFile={(f) => void importFile(f)}>
          {t("recipes.import")}
        </FileButton>
      }
    >
      {recipes.length === 0 && <EmptyState icon="recipe" text={t("recipes.empty")} />}
      <ul className="recipe-list">
        {recipes.map((r) => (
          <li key={r.id} className="recipe">
            <div className="recipe-head">
              <b>{r.name}</b>
              <Chip>{r.mode}</Chip>
            </div>
            <span className="muted mono ellipsis">{r.url ?? t("recipes.urlsAtRun")}</span>
            {r.last_run && <span className="muted">{t("recipes.lastRun", { status: statusText(r.last_run.status), count: r.last_run.row_count })}</span>}
            {r.schedule && <Toggle label={<>{t("recipes.schedule")} <code>{r.schedule.cron}</code></>} checked={r.schedule.enabled} disabled={busy !== null} onChange={() => void toggle(r)} />}
            <div className="actions">
              <Button disabled={busy !== null || !r.url} onClick={() => void runNow(r)}>
                {busy === r.id ? t("recipes.running") : t("recipes.runNow")}
              </Button>
              <Button variant={armed === r.id ? "danger" : "ghost"} icon="trash" disabled={busy !== null} onClick={() => (armed === r.id ? void remove(r) : setArmed(r.id))}>
                {armed === r.id ? t("recipes.confirmDelete") : t("common.delete")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      {err && (
        <p className="error" role="alert">
          {err}
        </p>
      )}
    </Card>
  );
}
