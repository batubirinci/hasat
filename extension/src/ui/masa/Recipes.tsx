import { useCallback, useEffect, useState } from "react";
import type { Recipe, SinkRef } from "@hasat/shared";
import type { TableStatus } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { dateTime, t } from "../i18n";
import { Chip, EmptyState, FileButton } from "../kit";
import { errMsg } from "../shared";
import { STATUS_TONE } from "../sidepanel/RunStep";
import { cronWords } from "./cron";
import { routeHash } from "./route";
import { modeName } from "./runs";
import { NeedDaemon } from "./RunView";

/** list_recipes' answer for one recipe. */
export type RecipeSummary = {
  id: string;
  name: string;
  mode: string;
  url?: string;
  url_count?: number;
  key?: string;
  schedule?: Recipe["schedule"];
  next_run?: string;
  sinks?: SinkRef[];
  last_run?: { run_id: string; status: TableStatus; row_count: number; started_at: string };
};

/** A schedule in words ("her gün 08:00"), the raw cron when it has none, "off" for a disabled one; "—" without a schedule. */
export function scheduleText(s: Recipe["schedule"]): string {
  if (!s) return "—";
  const words = cronWords(s.cron) ?? s.cron;
  return s.enabled ? words : t("recipes.scheduleOff", { schedule: words });
}
/** Sink names; an inline file sink by its type. */
export const sinkNames = (sinks?: SinkRef[]): string => (sinks?.length ? sinks.map((s) => (typeof s === "string" ? s : s.type)).join(", ") : "—");

/** Tarifler: the daemon's recipes with schedule in words, next run, last run and sinks; Import. */
export function Recipes() {
  const bridge = useBridgeStatus();
  const connected = bridge === "connected";
  const [recipes, setRecipes] = useState<RecipeSummary[] | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(
    () =>
      daemonCall<{ recipes: RecipeSummary[] }>("list_recipes").then(
        (r) => setRecipes(r.recipes),
        (e: unknown) => setErr(errMsg(e)),
      ),
    [],
  );
  useEffect(() => void (connected && load()), [connected, load]);

  async function importFile(f: File) {
    setErr("");
    setMsg("");
    try {
      const { recipe, warnings } = await daemonCall<{ recipe: Recipe; warnings: string[] }>("import_recipe", { json: await f.text() });
      setMsg(`${t("recipes.imported", { name: recipe.name })}${warnings.length ? ` — ${warnings.join("; ")}` : ""}`);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (bridge === null) return <p className="muted">{t("common.loading")}</p>;
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t("nav.recipes")}</h1>
        {connected && (
          <div className="actions">
            <FileButton accept=".json" onFile={(f) => void importFile(f)}>
              {t("recipes.import")}
            </FileButton>
          </div>
        )}
      </header>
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
      {!connected ? (
        <NeedDaemon text={t("recipes.needDaemon")} />
      ) : recipes === null ? (
        <p className="muted">{t("common.loading")}</p>
      ) : recipes.length === 0 ? (
        <EmptyState icon="recipe" text={t("recipes.empty")} />
      ) : (
        <div className="list-scroll">
          <table className="list">
            <thead>
              <tr>
                <th scope="col">{t("runs.colName")}</th>
                <th scope="col">{t("recipes.colMode")}</th>
                <th scope="col">{t("recipes.schedule")}</th>
                <th scope="col">{t("recipes.colNext")}</th>
                <th scope="col">{t("recipes.colLast")}</th>
                <th scope="col">{t("recipes.colSinks")}</th>
              </tr>
            </thead>
            <tbody>
              {recipes.map((r) => (
                <tr key={r.id} onClick={(e) => (e.target as Element).closest("a") || (location.hash = routeHash({ page: "recipe", id: r.id }))}>
                  <td className="list-name">
                    <a href={routeHash({ page: "recipe", id: r.id })}>{r.name}</a>
                  </td>
                  <td>{modeName(r.mode)}</td>
                  <td>{scheduleText(r.schedule)}</td>
                  <td className="muted">{r.next_run ? dateTime(Date.parse(r.next_run)) : "—"}</td>
                  <td>
                    {r.last_run ? (
                      <span className="row">
                        <Chip tone={STATUS_TONE[r.last_run.status]}>{t(`status.${r.last_run.status}`)}</Chip>
                        <span className="muted">{t("home.rows", { count: r.last_run.row_count })}</span>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="mono">{sinkNames(r.sinks)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
