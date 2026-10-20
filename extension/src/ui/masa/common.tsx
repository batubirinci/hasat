import { useEffect, useState, type MouseEvent } from "react";
import type { SinkRef } from "@hasat/shared";
import { t } from "../i18n";
import { Icon } from "../icons";
import { Button, EmptyState } from "../kit";
import { routeHash, type Route } from "./route";

/** The "daemon needed" state, with the way to Bağlantılar. */
export const NeedDaemon = ({ text = t("masa.needDaemon") }: { text?: string }) => (
  <EmptyState
    icon="plug"
    text={text}
    action={
      <a className="btn btn-secondary" href={routeHash({ page: "connections" })}>
        <Icon name="plug" /> {t("nav.connections")}
      </a>
    }
  />
);

/** Sink names; an inline file sink by its type. */
export const sinkNames = (sinks?: SinkRef[]): string => (sinks?.length ? sinks.map((s) => (typeof s === "string" ? s : s.type)).join(", ") : "—");

/** A list row's click: opens the route, unless the click was on the row's own link (that one navigates itself). */
export const openRow = (route: Route) => (e: MouseEvent) => void ((e.target as Element).closest("a") || (location.hash = routeHash(route)));

/** Sil: the first click arms it ("Gerçekten sil"), the second deletes; it disarms when it loses focus or after 5 s. */
export function DeleteButton({ onDelete, disabled }: { onDelete: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const i = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(i);
  }, [armed]);
  return (
    <Button variant={armed ? "danger" : "ghost"} icon="trash" disabled={disabled} onBlur={() => setArmed(false)} onClick={() => (armed ? onDelete() : setArmed(true))}>
      {armed ? t("recipes.confirmDelete") : t("common.delete")}
    </Button>
  );
}
