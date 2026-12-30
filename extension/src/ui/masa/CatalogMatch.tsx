import { useEffect, useRef, useState } from "react";
import { matchCatalogs, decisionRows, pairId, evidenceText, type Comparison, type Decisions } from "../../core/catalogIdentity";
import { toCSV } from "../../core/export";
import { listTables } from "../../db";
import { daemonCall, useBridgeStatus } from "../daemon";
import { t } from "../i18n";
import { Button } from "../kit";
import { download } from "../shared";
import { readCatalog } from "./catalogRead";
import { routeHash } from "./route";
import { fromPanel, fromDaemon, mergeRuns, type RunItem, type DaemonRuns } from "./runs";

const batch = 20;
export function CatalogMatch() {
  const bridge = useBridgeStatus(),
    [panel, setPanel] = useState<RunItem[]>([]),
    [daemon, setDaemon] = useState<RunItem[]>([]);
  const [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [netBusy, setNetBusy] = useState(false);
  const [panelErr, setPanelErr] = useState(false),
    [daemonErr, setDaemonErr] = useState(false);
  const epoch = useRef(0),
    version = useRef(0);
  const [a, setA] = useState(""),
    [b, setB] = useState(""),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  const [cmp, setCmp] = useState<Comparison | null>(null),
    [d, setD] = useState<Decisions>({}),
    [result, setResult] = useState(false),
    [shown, setShown] = useState(batch);
  const statusRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    void listTables().then(
      (m) => {
        if (live) setPanel(m.map((v) => fromPanel({ ...v, id: v.id! })));
      },
      () => {
        if (live) setPanelErr(true);
      },
    );
    return () => {
      live = false;
      version.current++;
    };
  }, []);
  async function more(at: number, token: number) {
    setNetBusy(true);
    try {
      const x = await daemonCall<DaemonRuns>("list_runs", { limit: 50, offset: at });
      if (epoch.current !== token) return;
      setDaemon((prev) => mergeRuns(at ? prev : [], x.runs.map(fromDaemon)));
      setOffset(at + x.runs.length);
      setTotal(x.runs.length ? (x.total ?? at + x.runs.length) : at);
      setDaemonErr(false);
    } catch {
      if (epoch.current === token) setDaemonErr(true);
    } finally {
      if (epoch.current === token) setNetBusy(false);
    }
  }
  useEffect(() => {
    const n = ++epoch.current;
    setDaemon([]);
    setOffset(0);
    setTotal(0);
    setNetBusy(false);
    setDaemonErr(false);
    if (bridge === "connected") void more(0, n);
    return () => {
      epoch.current++;
    };
  }, [bridge]);
  useEffect(() => {
    if (cmp) statusRef.current?.focus();
  }, [cmp, result]);
  const opts = mergeRuns(panel, daemon).filter((r) => r.status === "completed");
  function clear() {
    version.current++;
    setCmp(null);
    setD({});
    setErr("");
    setBusy(false);
    setResult(false);
    setShown(batch);
  }
  async function compare() {
    const l = opts.find((r) => r.key === a),
      r = opts.find((r) => r.key === b);
    if (!l || !r || a === b) {
      setErr(t("match.empty"));
      return;
    }
    clear();
    const token = version.current;
    setBusy(true);
    const cancel = () => token !== version.current;
    try {
      const [x, y] = await Promise.all([readCatalog(l, cancel), readCatalog(r, cancel)]);
      if (!cancel()) setCmp(matchCatalogs(x, y));
    } catch (e) {
      if (!cancel()) setErr(t(e instanceof RangeError ? "match.limit" : "match.incomplete"));
    } finally {
      if (!cancel()) setBusy(false);
    }
  }
  const select = (label: string, value: string, change: (v: string) => void) => (
    <label>
      {label}
      <select
        className="input"
        aria-label={label}
        value={value}
        onChange={(e) => {
          clear();
          change(e.target.value);
        }}
      >
        <option value="">{t("match.pick")}</option>
        {opts.map((o) => (
          <option key={o.key} value={o.key}>
            {o.name} · {t(`source.${o.source}`)} · {o.key} ({o.rows})
          </option>
        ))}
      </select>
    </label>
  );
  const rows = cmp ? decisionRows(cmp, d) : [],
    occupiedL = new Set(rows.map((x) => x.left_row - 1)),
    occupiedR = new Set(rows.map((x) => x.right_row - 1));
  const reviews = cmp?.pairs.filter((p) => p.kind === "review") ?? [];
  const locked = (p: { a: number; b: number }) => occupiedL.has(p.a) || occupiedR.has(p.b);
  const pending = reviews.filter((p) => !d[pairId(p)] && !locked(p)).length;
  const decision = (k: string, val: "accept" | "reject" | undefined) => setD((v) => ({ ...v, [k]: val }));
  function report() {
    const exportRows = rows.map((row) => ({ left_catalog: a, right_catalog: b, ...row }));
    if (exportRows.length)
      download("hasat-catalog-matches.csv", toCSV(Object.keys(exportRows[0]), exportRows), "text/csv;charset=utf-8");
  }
  return (
    <div className="page match-page">
      <a className="btn btn-ghost back-link" href={routeHash({ page: "runs" })}>
        {t("run.allRuns")}
      </a>
      <header>
        <h1>{t("match.title")}</h1>
        <p className="muted">{t("match.scope")}</p>
      </header>
      {!cmp ? (
        <>
          <div className="match-select">
            {select(t("match.a"), a, setA)}
            {select(t("match.b"), b, setB)}
          </div>
          {bridge !== null && bridge !== "connected" && <small>{t("match.service")}</small>}
          {(panelErr || daemonErr) && <p role="alert">{t("match.loadError")}</p>}
          {offset < total && (
            <Button disabled={netBusy} onClick={() => void more(offset, epoch.current)}>
              {t("match.moreRuns")}
            </Button>
          )}
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
          <div>
            <Button variant="primary" disabled={busy} onClick={() => void compare()}>
              {busy ? t("common.loading") : t("match.run")}
            </Button>
            {busy && <Button onClick={clear}>{t("match.end")}</Button>}
          </div>
        </>
      ) : (
        <>
          <div className="actions">
            <Button onClick={clear}>{t("match.change")}</Button>
          </div>
          {!result ? (
            <>
              <h2 tabIndex={-1} ref={statusRef}>
                {t("match.summary", { auto: cmp.pairs.length - reviews.length, review: pending })}
              </h2>
              <small>
                {t("match.unmatched", {
                  a: cmp.left.length - new Set(cmp.pairs.map((p) => p.a)).size,
                  b: cmp.right.length - new Set(cmp.pairs.map((p) => p.b)).size,
                })}
              </small>
              {!cmp.pairs.length && <p>{t("match.nothing")}</p>}
              <div>
                <Button
                  variant="primary"
                  onClick={() => {
                    setResult(true);
                    setShown(batch);
                  }}
                >
                  {t("match.result")}
                </Button>
              </div>
              {cmp.pairs.slice(0, shown).map((p) => {
                const key = pairId(p),
                  l = cmp.left[p.a],
                  r = cmp.right[p.b],
                  v = d[key],
                  blocked = p.kind === "review" && !v && locked(p);
                return (
                  <section className="card match-pair" key={key} data-pair={key}>
                    <strong>
                      {p.kind === "auto"
                        ? t("match.auto")
                        : v === "accept"
                          ? t("match.accepted")
                          : v === "reject"
                            ? t("match.rejected")
                            : blocked
                              ? t("match.locked")
                              : t("match.review")}{" "}
                      · {t(p.reason === "title" ? "match.titleOnly" : p.reason === "gtin" ? "match.gtin" : "match.maker")}
                    </strong>
                    {[l, r].map((x, i) => (
                      <div key={i}>
                        <b>
                          {i ? "B" : "A"} · {t("match.row", { n: (i ? p.b : p.a) + 1 })}
                        </b>
                        : {x.raw.title || t("match.unknown")}
                      </div>
                    ))}
                    <details>
                      <summary>{t("match.evidence")}</summary>
                      {p.checkFields && (
                        <div data-check-fields>
                          {t("match.checkFields")}{" "}
                          {[a, b].map((k, i) => {
                            const run = opts.find((o) => o.key === k);
                            return run ? (
                              <a key={k} href={routeHash(run.route)} target="_blank" rel="noreferrer">
                                {i ? "B" : "A"}
                                {(i ? p.b : p.a) + 1}{" "}
                              </a>
                            ) : (
                              <span key={k}>
                                {i ? "B" : "A"}
                                {(i ? p.b : p.a) + 1}{" "}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {[l, r].map((x, i) => (
                        <div key={i} className="match-proof" data-proof={i ? "B" : "A"}>
                          <b>{i ? "B" : "A"}:</b> {evidenceText(x) || x.raw.title || t("match.unknown")}
                        </div>
                      ))}
                    </details>
                    {p.kind === "review" && !blocked && (
                      <div className="actions">
                        {v ? (
                          <Button onClick={() => decision(key, undefined)}>{t("match.undo")}</Button>
                        ) : (
                          <>
                            <Button onClick={() => decision(key, "accept")}>{t("match.accept")}</Button>
                            <Button onClick={() => decision(key, "reject")}>{t("match.reject")}</Button>
                          </>
                        )}
                      </div>
                    )}
                  </section>
                );
              })}
              {shown < cmp.pairs.length && <Button onClick={() => setShown((n) => n + batch)}>{t("match.more")}</Button>}
            </>
          ) : (
            <>
              <h2 tabIndex={-1} ref={statusRef}>
                {t("match.count", { n: rows.length })}
              </h2>
              {pending > 0 && <small>{t("match.pending", { n: pending })}</small>}
              {!rows.length && <p>{t("match.noMatch")}</p>}
              <div className="actions">
                <Button
                  onClick={() => {
                    setResult(false);
                    setShown(batch);
                  }}
                >
                  {t("match.back")}
                </Button>
                {rows.length > 0 && (
                  <Button variant="primary" onClick={report}>
                    {t("match.csv")}
                  </Button>
                )}
              </div>
              {rows.slice(0, shown).map((x) => (
                <div className="card match-pair" key={x.left_row}>
                  <b>
                    A{x.left_row} → B{x.right_row} · {t(x.decision === "auto" ? "match.auto" : "match.accepted")}
                  </b>
                  <span>
                    {x.left_name} → {x.right_name}
                  </span>
                </div>
              ))}
              {shown < rows.length && <Button onClick={() => setShown((n) => n + batch)}>{t("match.moreResult")}</Button>}
            </>
          )}
        </>
      )}
    </div>
  );
}
