import { useState } from "react";
import type { Recipe } from "@hasat/shared";
import { daemonCall, daemonConnected, downloadRecipe } from "../daemon";
import { t } from "../i18n";
import { Button, Card, Field, Select } from "../kit";
import { errMsg } from "../shared";

/** What a tool contributes to a recipe; name, key, schedule and id are filled in here. */
export type RecipeDraft = Omit<Recipe, "kind" | "schemaVersion" | "id" | "name" | "key" | "schedule">;

/** "Tarif yap": saves to the daemon when connected (name, optional cron schedule, key column), otherwise downloads a .recipe.json file. */
export function SaveRecipe({ draft, columns, defaultName }: { draft: () => RecipeDraft | null; columns: string[]; defaultName: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cron, setCron] = useState("");
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function save() {
    const d = draft();
    if (!d) return setErr(t("recipe.nothing"));
    setErr("");
    const recipe: Recipe = {
      kind: "hasat/recipe",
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
        setMsg(t("recipe.saved", { name: recipe.name }));
      } else {
        downloadRecipe(recipe);
        setMsg(t("recipe.downloaded"));
      }
      setOpen(false);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  if (!open)
    return (
      <>
        <Button
          icon="recipe"
          onClick={() => {
            setName(defaultName);
            setMsg("");
            setOpen(true);
          }}
        >
          {t("recipe.make")}
        </Button>
        {msg && (
          <p className="muted" role="status">
            {msg}
          </p>
        )}
      </>
    );
  return (
    <Card title={t("recipe.make")} className="recipe-form">
      <Field label={t("recipe.name")}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t("recipe.schedule")} hint={t("recipe.scheduleHint")}>
        <input className="input mono" placeholder="0 8 * * *" value={cron} onChange={(e) => setCron(e.target.value)} />
      </Field>
      <Field label={t("recipe.key")}>
        <Select value={key} options={[{ value: "", label: t("recipe.noKey") }, ...columns.map((c) => ({ value: c, label: c }))]} onChange={setKey} />
      </Field>
      {err && <p className="error">{err}</p>}
      <div className="actions">
        <Button variant="primary" onClick={() => void save()}>
          {t("common.save")}
        </Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          {t("common.cancel")}
        </Button>
      </div>
    </Card>
  );
}
