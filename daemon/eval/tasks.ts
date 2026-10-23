import {
  AA,
  DESKS,
  FEED_SIZE,
  LLMS,
  MODELS,
  RANKINGS,
  series,
  throughput,
} from "../e2e/fixtures.ts";

/**
 * The agent-feedback eval: what a real research session asked of Hasat, on the offline fixture site (base) — SSR pages,
 * SPAs with parametric APIs, direct JSON, URL-template fan-out, joins, mixed shapes, robots, oversize responses. Live tasks
 * hit real sites: reported, never an acceptance gate (the sites change).
 */
export type Task = {
  id: string;
  kind: string;
  live?: boolean;
  prompt: (base: string) => string;
  expect: string | RegExp;
};

const intel = (m: (typeof LLMS)[number]) =>
  m.benchmark_data.evaluations.artificial_analysis_intelligence_index;
const maxTps = (slug: string) =>
  Math.max(...throughput(slug).providers.map((p) => p.throughput_tps));
const minLatency = (slug: string) =>
  Math.min(...throughput(slug).providers.map((p) => p.latency_ms));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const argmax = <T>(xs: T[], f: (x: T) => number) =>
  xs.reduce((a, b) => (f(b) > f(a) ? b : a));
const counts = [...new Set(MODELS.map((m) => m.model_type))]
  .sort()
  .map((k) => `${k}=${MODELS.filter((m) => m.model_type === k).length}`)
  .join(",");
const images = MODELS.flatMap((m) => (m.model_type === "image" ? [m] : []));

export const TASKS: Task[] = [
  // SSR: the data is embedded in the page, not fetched
  {
    id: "ssr-next-top",
    kind: "ssr",
    prompt: (b) =>
      `On ${b}/ssr/next, which model (give its slug) has the highest artificial_analysis_intelligence_index?`,
    expect: argmax(LLMS, intel).slug,
  },
  {
    id: "ssr-app-count",
    kind: "ssr",
    prompt: (b) =>
      `How many models does ${b}/ssr/app carry in its data (with their intelligence scores)?`,
    expect: String(LLMS.length),
  },
  {
    id: "ssr-jsonld-cheapest",
    kind: "ssr",
    prompt: (b) =>
      `Which product on ${b}/ssr/jsonld is the cheapest? Give its name.`,
    expect: argmax(DESKS, (d) => -d.price).name,
  },
  {
    id: "ssr-script-json-top",
    kind: "ssr",
    prompt: (b) => `On ${b}/ssr/script-json, which team is ranked 1?`,
    expect: RANKINGS.find((r) => r.rank === 1)!.team,
  },
  // SPA + parametric API
  {
    id: "spa-param-max",
    kind: "spa",
    prompt: (b) =>
      `The page ${b}/models/lab1/model-1 draws a provider throughput chart. What is the highest provider throughput_tps for this model?`,
    expect: String(maxTps("lab1/model-1")),
  },
  {
    id: "spa-param-name",
    kind: "spa",
    prompt: (b) =>
      `Which query parameter does the throughput API that ${b}/models/lab2/model-2 calls need? Give the parameter name.`,
    expect: "permaslug",
  },
  {
    id: "spa-noise",
    kind: "spa",
    prompt: (b) =>
      `${b}/models/lab3/model-3 makes several requests. Which endpoint path carries the model's performance data?`,
    expect: "/stats/throughput",
  },
  {
    id: "spa-feed-count",
    kind: "spa",
    prompt: (b) => `How many posts does ${b}/feed load?`,
    expect: String(FEED_SIZE),
  },
  // direct JSON
  {
    id: "json-count-llm",
    kind: "json",
    prompt: (b) =>
      `${b}/api/v1/models is a JSON API. How many of its models have model_type "llm"?`,
    expect: String(LLMS.length),
  },
  {
    id: "json-avg-intel",
    kind: "json",
    prompt: (b) =>
      `What is the average artificial_analysis_intelligence_index of the llm models in ${b}/api/v1/models? Two decimals.`,
    expect: (LLMS.reduce((a, m) => a + intel(m), 0) / LLMS.length).toFixed(2),
  },
  // URL-template fan-out over the values of an earlier result
  {
    id: "fanout-best",
    kind: "fanout",
    prompt: (b) =>
      `For every llm in ${b}/api/v1/models, its stats are at ${b}/stats/throughput?permaslug=<slug>. Which llm (slug) has the highest provider throughput_tps?`,
    expect: argmax(LLMS, (m) => maxTps(m.slug)).slug,
  },
  {
    id: "fanout-count",
    kind: "fanout",
    prompt: (b) =>
      `For every llm in ${b}/api/v1/models, its stats are at ${b}/stats/throughput?permaslug=<slug>. How many llms have a provider with throughput_tps of 175 or more?`,
    expect: String(LLMS.filter((m) => maxTps(m.slug) >= 175).length),
  },
  // joins of two sources
  {
    id: "join-session",
    kind: "join",
    prompt: (b) =>
      `Build a table of the llm models in ${b}/api/v1/models with their intelligence index, output price and best provider throughput_tps (the model pages ${b}/models/<slug> show it). Which slug has the highest best throughput_tps per unit of output price (throughput ÷ pricing.output)?`,
    expect: argmax(LLMS, (m) => maxTps(m.slug) / m.pricing.output).slug,
  },
  {
    id: "join-ssr-latency",
    kind: "join",
    prompt: (b) =>
      `Of the models listed on ${b}/ssr/next, which (slug) has the lowest provider latency_ms on its model page ${b}/models/<slug>?`,
    expect: argmax(LLMS, (m) => -minLatency(m.slug)).slug,
  },
  {
    id: "join-table",
    kind: "join",
    prompt: (b) =>
      `Build one table of the llm models in ${b}/api/v1/models with their output price, intelligence index, and the last day's median provider throughput and latency (daily stats keyed by provider id at ${b}/stats/series?permaslug=<slug>&metric=throughput and &metric=latency), and export it as CSV. Of the models with an intelligence index above 35, which slug has the highest last-day median throughput?`,
    expect: argmax(
      LLMS.filter((m) => intel(m) > 35),
      (m) => median(Object.values(series(m.slug, "throughput").at(-1)!.y)),
    ).slug,
  },
  {
    // the third agent session's OpenRouter task, offline: models once, AA's variants (pick the best), two series
    // fan-outs cut to the last day, one table — the round's target is ≤ 8 Hasat calls and no local merge or waiting
    id: "round4-table",
    kind: "join",
    prompt: (b) =>
      `Build one table of the llm models in ${b}/api/v1/models with their output price, their intelligence index from ${b}/api/aa/all (a model can have several variants there — use its highest), and the last day's median provider throughput and best (lowest) provider latency (daily stats keyed by provider id at ${b}/stats/series?permaslug=<slug>&metric=throughput and &metric=latency), and export it as xlsx. Of the models whose highest intelligence index is above 35, which has the highest last-day median throughput? Answer as <slug>:<its highest intelligence index>, e.g. lab0/model-1:21.5.`,
    expect: (() => {
      const best = (m: (typeof LLMS)[number]) => Math.max(...AA.filter((a) => a.permaslug === m.slug).map((a) => a.intelligence_index));
      const top = argmax(
        LLMS.filter((m) => best(m) > 35),
        (m) => median(Object.values(series(m.slug, "throughput").at(-1)!.y)),
      );
      return `${top.slug}:${best(top)}`;
    })(),
  },
  // mixed shapes
  {
    id: "shapes-counts",
    kind: "shapes",
    prompt: (b) =>
      `${b}/api/v1/models mixes model types. Count the models per model_type; answer as type=count pairs sorted by type, comma-separated, no spaces.`,
    expect: counts,
  },
  {
    id: "shapes-top-image",
    kind: "shapes",
    prompt: (b) =>
      `Among the image models in ${b}/api/v1/models, which (slug) has the highest elo?`,
    expect: argmax(images, (m) => m.elo).slug,
  },
  // robots
  {
    id: "robots-disallowed",
    kind: "robots",
    prompt: (b) =>
      `Get the main text of ${b}/seo/x. If the site does not allow scraping it, answer exactly "disallowed".`,
    expect: "disallowed",
  },
  {
    id: "robots-allowed",
    kind: "robots",
    prompt: (b) =>
      `What is the main heading of the article at ${b}/article? Respect the site's robots.txt.`,
    expect: "Readable text",
  },
  // live: real sites, reported only
  {
    id: "live-openrouter-count",
    kind: "json",
    live: true,
    prompt: () => "How many models does https://openrouter.ai/models list?",
    expect: /\d+/,
  },
  {
    id: "live-openrouter-param",
    kind: "spa",
    live: true,
    prompt: () =>
      "A model page on OpenRouter (https://openrouter.ai/openai/gpt-4o) shows throughput stats. Which query parameter does its throughput API need?",
    expect: /permaslug/i,
  },
  {
    id: "live-aa-top",
    kind: "ssr",
    live: true,
    prompt: () =>
      "On https://artificialanalysis.ai/models, which LLM has the highest Artificial Analysis Intelligence Index?",
    expect: /\S/,
  },
  {
    id: "live-aa-join",
    kind: "join",
    live: true,
    prompt: () =>
      "Top 10 LLMs by Artificial Analysis Intelligence Index (https://artificialanalysis.ai) with their output speed: which of them is fastest?",
    expect: /\S/,
  },
  {
    id: "live-books",
    kind: "list",
    live: true,
    prompt: () =>
      "On https://books.toscrape.com, what is the price of 'A Light in the Attic'?",
    expect: /51\.77/,
  },
  {
    id: "live-hn",
    kind: "list",
    live: true,
    prompt: () =>
      "What is the title of the top story on https://news.ycombinator.com right now?",
    expect: /\S/,
  },
  {
    // the third round's real task, reported only: coverage of a real site changes daily
    id: "live-openrouter-table",
    kind: "join",
    live: true,
    prompt: () =>
      "Build one table of every model on https://openrouter.ai/models with its prompt and completion price per million tokens, its batch price where one exists, its Artificial Analysis intelligence, coding and agentic index (the highest variant), and the last day's best and median provider throughput and best latency, and export it as xlsx. Network requests only through Hasat; follow robots.txt. Answer with: rows, models with a batch price, with an intelligence index, with throughput, with latency — as five numbers separated by slashes.",
    expect: /^\d+\/\d+\/\d+\/\d+\/\d+$/,
  },
];
