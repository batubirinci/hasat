import { describe, expect, it } from "vitest";
import { parseRobots, robotsDecision } from "@hasat/shared";

const txt = `# comment
User-agent: *
Disallow: /seo/
Disallow: /private
Allow: /private/ok
Disallow: /*.pdf$
Crawl-delay: 2

User-agent: OtherBot
Disallow: /

Sitemap: https://s.test/sitemap.xml
`;

describe("robots.txt rules (RFC 9309)", () => {
  const r = parseRobots(txt);
  const at = (u: string) => robotsDecision(r, `https://s.test${u}`);

  it("the * group for Hasat; longest match wins, Allow on a tie; * and $ wildcards", () => {
    expect(at("/seo/x")).toEqual({ allowed: false, rule: "Disallow: /seo/", crawlDelayMs: 2000 });
    expect(at("/article")).toEqual({ allowed: true, crawlDelayMs: 2000 });
    expect(at("/private/page").allowed).toBe(false);
    expect(at("/private/ok/1")).toMatchObject({ allowed: true });
    expect(at("/doc.pdf").allowed).toBe(false);
    expect(at("/doc.pdf?x=1").allowed).toBe(true); // $ anchors the end of path + query
  });

  it("a group naming Hasat replaces *; an empty Disallow allows everything; no rules allow everything", () => {
    const own = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: Hasat\nDisallow: /admin\nDisallow:\n");
    expect(robotsDecision(own, "https://s.test/products").allowed).toBe(true);
    expect(robotsDecision(own, "https://s.test/admin/x")).toMatchObject({ allowed: false, rule: "Disallow: /admin" });
    expect(robotsDecision(parseRobots(""), "https://s.test/anything")).toEqual({ allowed: true });
    expect(robotsDecision(parseRobots("User-agent: Hasat\nUser-agent: Other\nDisallow: /x\n"), "https://s.test/x/1").allowed).toBe(false); // agents share a group
    expect(robotsDecision(parseRobots("User-agent:\nDisallow: /\n"), "https://s.test/x").allowed).toBe(true); // an empty agent names nobody
    expect(robotsDecision(parseRobots("User-agent: *\nDisallow: /a$b\n"), "https://s.test/a$b").allowed).toBe(false); // $ inside a path is a character
  });

  it("Google's Maps rules: search allowed, place pages not", () => {
    const g = parseRobots("User-agent: *\nAllow: /maps/search/\nDisallow: /maps/\n");
    expect(robotsDecision(g, "https://www.google.com/maps/search/cafes").allowed).toBe(true);
    expect(robotsDecision(g, "https://www.google.com/maps/place/Cafe+1/@1,2").allowed).toBe(false);
  });
});
