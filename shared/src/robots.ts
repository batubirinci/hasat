/** A robots.txt as groups of user agents with their rules (RFC 9309). */
export type RobotsRules = { agents: string[]; rules: { allow: boolean; path: string }[]; crawlDelay?: number }[];

/** A site that answered neither robots.txt nor the page: not a robots.txt matter (rows _status error); the daemon tells such errors by this text. */
export const SITE_UNREACHABLE = "is unreachable from here (no answer to robots.txt nor to the page";
export const siteUnreachable = (host: string, seconds: number) => `${host} ${SITE_UNREACHABLE} in ${seconds} s — the site is down or blocks this network)`;

/** Hasat's product token: a group naming it replaces the * group. */
const AGENT = "hasat";

export function parseRobots(text: string): RobotsRules {
  const groups: RobotsRules = [];
  let current: RobotsRules[number] | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!lastWasAgent || !current) groups.push((current = { agents: [], rules: [] })); // consecutive agent lines share a group
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if ((key === "allow" || key === "disallow") && value) current.rules.push({ allow: key === "allow", path: value });
    else if (key === "crawl-delay" && Number(value) >= 0) current.crawlDelay = Number(value);
  }
  return groups;
}

/** A rule's path as a regex over path + query: * is any run, a final $ the end. */
const toRegex = (p: string) =>
  new RegExp(`^${p.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\$(?!$)/g, "\\$").replace(/\*/g, ".*")}`);

/**
 * May Hasat fetch url? The groups naming Hasat, else the * groups; the longest matching rule wins, Allow on a tie; no
 * match = allowed. crawlDelayMs = the group's Crawl-delay. ponytail: paths compare as written (no percent-decoding).
 */
export function robotsDecision(groups: RobotsRules, url: string): { allowed: boolean; rule?: string; crawlDelayMs?: number } {
  const own = groups.filter((g) => g.agents.some((a) => a.split("/")[0] === AGENT)); // the product token, case-insensitive
  const apply = own.length ? own : groups.filter((g) => g.agents.includes("*"));
  const u = new URL(url);
  const target = u.pathname + u.search;
  let best: { allow: boolean; path: string } | undefined;
  for (const r of apply.flatMap((g) => g.rules))
    if (toRegex(r.path).test(target) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  const delay = apply.find((g) => g.crawlDelay !== undefined)?.crawlDelay;
  return {
    allowed: !best || best.allow,
    ...(best && !best.allow ? { rule: `Disallow: ${best.path}` } : {}),
    ...(delay !== undefined ? { crawlDelayMs: delay * 1000 } : {}),
  };
}
