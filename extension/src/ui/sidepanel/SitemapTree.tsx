import { useMemo, useState } from "react";
import { t } from "../i18n";
import { Button } from "../kit";

export type ParsedSitemap = { kind: "index" | "urlset"; locs: string[] };
export type SitemapGroup = { prefix: string; urls: string[] };
export type FetchSitemapResult = { urls: string[]; subSitemaps: number; truncated: boolean };

const DEFAULT_MAX_URLS = 500;
const DEFAULT_MAX_CHILDREN = 5;

function decodeXmlEntities(s: string): string {
  return s
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

/** Parses a sitemap `<urlset>` or `<sitemapindex>` XML body into unique HTTP(S) `<loc>` entries. */
export function parseSitemapXml(xml: string, max = DEFAULT_MAX_URLS): ParsedSitemap {
  const kind: "index" | "urlset" = /<sitemapindex\b/i.test(xml) ? "index" : "urlset";
  const locs: string[] = [];
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const u = decodeXmlEntities(m[1].trim());
    if (/^https?:\/\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      locs.push(u);
      if (locs.length >= max) break;
    }
  }
  return { kind, locs };
}

/**
 * Fetches `${origin}/sitemap.xml`. If it is a `<sitemapindex>`, follows up to `maxChildSitemaps`
 * same-origin child sitemaps and merges unique URLs up to `maxUrls`.
 */
export async function fetchSitemapUrls(
  origin: string,
  fetcher: typeof fetch = fetch,
  opts?: { maxUrls?: number; maxChildSitemaps?: number },
): Promise<FetchSitemapResult> {
  const maxUrls = opts?.maxUrls ?? DEFAULT_MAX_URLS;
  const maxChildren = opts?.maxChildSitemaps ?? DEFAULT_MAX_CHILDREN;
  const rootRes = await fetcher(`${origin}/sitemap.xml`);
  if (!rootRes.ok) throw new Error(`HTTP ${rootRes.status}`);
  const root = parseSitemapXml(await rootRes.text(), maxUrls + 1);

  if (root.kind === "urlset") {
    return {
      urls: root.locs.slice(0, maxUrls),
      subSitemaps: 0,
      truncated: root.locs.length > maxUrls,
    };
  }

  const sameOriginChildren = root.locs.filter((u) => {
    try {
      return new URL(u).origin === origin;
    } catch {
      return false;
    }
  });
  const toFetch = sameOriginChildren.slice(0, maxChildren);
  let truncated = sameOriginChildren.length > maxChildren;
  const out: string[] = [];
  const seen = new Set<string>();
  let fetchedChildren = 0;

  for (const childUrl of toFetch) {
    if (out.length >= maxUrls) {
      truncated = true;
      break;
    }
    try {
      const r = await fetcher(childUrl);
      if (!r.ok) continue;
      fetchedChildren++;
      const parsed = parseSitemapXml(await r.text(), maxUrls - out.length + 1);
      for (const u of parsed.locs) {
        if (seen.has(u)) continue;
        if (out.length >= maxUrls) {
          truncated = true;
          break;
        }
        seen.add(u);
        out.push(u);
      }
    } catch {
      // ignore unreachable child sitemap so remaining ones still load
    }
  }
  return { urls: out, subSitemaps: fetchedChildren, truncated };
}

/** Groups URLs by first path segment prefix (`/products`, `/blog`, or `/` for root/top-level pages). */
export function buildSitemapTree(urls: string[]): SitemapGroup[] {
  const map = new Map<string, string[]>();
  for (const u of urls) {
    let prefix = "/";
    try {
      const segs = new URL(u).pathname.split("/").filter(Boolean);
      if (segs.length >= 2) prefix = `/${segs[0]}`;
    } catch {
      prefix = "/";
    }
    const list = map.get(prefix);
    if (list) list.push(u);
    else map.set(prefix, [u]);
  }
  return [...map.entries()]
    .map(([prefix, list]) => ({ prefix, urls: list }))
    .sort((a, b) => b.urls.length - a.urls.length || a.prefix.localeCompare(b.prefix));
}

/** Filters URLs by case-insensitive substring or regex (never throws on invalid regex). */
export function filterSitemapUrls(urls: string[], query: string, useRegex: boolean): { urls: string[]; regexError?: string } {
  const q = query.trim();
  if (!q) return { urls };
  if (!useRegex) {
    const lower = q.toLowerCase();
    return { urls: urls.filter((u) => u.toLowerCase().includes(lower)) };
  }
  try {
    const re = new RegExp(q, "i");
    return { urls: urls.filter((u) => re.test(u)) };
  } catch (e) {
    return { urls: [], regexError: e instanceof Error ? e.message : String(e) };
  }
}

function shortPath(u: string): string {
  try {
    const parsed = new URL(u);
    return `${parsed.pathname}${parsed.search}` || "/";
  } catch {
    return u;
  }
}

export function SitemapTree({
  urls,
  subSitemaps = 0,
  truncated = false,
  onImport,
  onClose,
}: {
  urls: string[];
  subSitemaps?: number;
  truncated?: boolean;
  onImport: (selected: string[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(urls));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const filtered = useMemo(() => filterSitemapUrls(urls, query, useRegex), [urls, query, useRegex]);
  const groups = useMemo(() => buildSitemapTree(filtered.urls), [filtered.urls]);
  const visibleSelected = useMemo(() => filtered.urls.filter((u) => selected.has(u)), [filtered.urls, selected]);

  function toggleUrl(u: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(u)) next.delete(u);
      else next.add(u);
      return next;
    });
  }

  function toggleGroup(groupUrls: string[]) {
    const allChecked = groupUrls.every((u) => selected.has(u));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const u of groupUrls) {
        if (allChecked) next.delete(u);
        else next.add(u);
      }
      return next;
    });
  }

  function toggleExpand(prefix: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(prefix)) next.delete(prefix);
      else next.add(prefix);
      return next;
    });
  }

  function selectAllVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const u of filtered.urls) next.add(u);
      return next;
    });
  }

  function clearVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const u of filtered.urls) next.delete(u);
      return next;
    });
  }

  return (
    <div className="sitemap-tree" data-sitemap-tree style={{ marginTop: 8, padding: 8, border: "1px solid var(--line)", borderRadius: 8 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6 }}>
        <input
          className="input mono"
          data-sitemap-filter
          aria-label={t("urls.sitemapFilter")}
          placeholder={t("urls.sitemapFilter")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ flex: 1 }}
        />
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, whiteSpace: "nowrap" }}>
          <input type="checkbox" data-sitemap-regex checked={useRegex} onChange={(e) => setUseRegex(e.target.checked)} />
          {t("urls.sitemapRegex")}
        </label>
      </div>

      {(subSitemaps > 0 || truncated) && (
        <p className="muted" style={{ fontSize: 12, margin: "0 0 6px" }}>
          {subSitemaps > 0 ? t("urls.sitemapIndexNote", { count: subSitemaps }) : ""}
          {subSitemaps > 0 && truncated ? " · " : ""}
          {truncated ? t("urls.sitemapTruncated", { count: urls.length }) : ""}
        </p>
      )}

      {filtered.regexError && (
        <p className="error" role="alert" style={{ margin: "0 0 6px" }}>
          {t("urls.sitemapBadRegex")}: {filtered.regexError}
        </p>
      )}

      <div className="actions" style={{ marginBottom: 6 }}>
        <Button variant="ghost" onClick={selectAllVisible}>
          {t("urls.sitemapSelectAll")}
        </Button>
        <Button variant="ghost" onClick={clearVisible}>
          {t("urls.sitemapClear")}
        </Button>
      </div>

      {groups.length === 0 ? (
        <p className="muted">{t("urls.sitemapNoMatch")}</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, maxHeight: 220, overflowY: "auto" }}>
          {groups.map((g) => {
            const checkedCount = g.urls.filter((u) => selected.has(u)).length;
            const allChecked = checkedCount === g.urls.length && g.urls.length > 0;
            const isOpen = expanded.has(g.prefix);
            return (
              <li key={g.prefix} style={{ marginBottom: 4 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-sitemap-toggle={g.prefix}
                    aria-expanded={isOpen}
                    onClick={() => toggleExpand(g.prefix)}
                    style={{ padding: "2px 6px", minWidth: 24 }}
                  >
                    {isOpen ? "▾" : "▸"}
                  </button>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, flex: 1, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      data-sitemap-group={g.prefix}
                      checked={allChecked}
                      ref={(el) => {
                        if (el) el.indeterminate = checkedCount > 0 && checkedCount < g.urls.length;
                      }}
                      onChange={() => toggleGroup(g.urls)}
                    />
                    <span className="mono">{g.prefix}</span>
                    <span className="muted">
                      ({checkedCount}/{g.urls.length})
                    </span>
                  </label>
                </div>
                {isOpen && (
                  <ul style={{ listStyle: "none", margin: "4px 0 4px 28px", padding: 0 }}>
                    {g.urls.map((u) => (
                      <li key={u} style={{ marginBottom: 2 }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", maxWidth: "100%" }} title={u}>
                          <input type="checkbox" data-sitemap-url={u} checked={selected.has(u)} onChange={() => toggleUrl(u)} />
                          <span className="mono ellipsis">{shortPath(u)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="actions" style={{ marginTop: 8 }}>
        <Button variant="primary" data-sitemap-import disabled={visibleSelected.length === 0} onClick={() => onImport(visibleSelected)}>
          {t("urls.sitemapImport", { count: visibleSelected.length })}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
