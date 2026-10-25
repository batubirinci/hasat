import { describe, expect, it } from "vitest";
import { sniffPlainXml } from "../src/content/pageinfo";

const doc = (contentType: string, text: string | null) => ({ contentType, body: text === null ? null : { textContent: text } });

describe("sniffPlainXml: an XML document the browser shows as plain text", () => {
  it("news.ycombinator.com/rss: a plain-text document whose text is an RSS feed (Chrome shows it as text/plain, with no XML viewer)", () => {
    expect(sniffPlainXml(doc("text/plain", '<rss version="2.0"><channel><title>Hacker News</title><link>https://news.ycombinator.com/</link>'))).toBe("XML");
  });

  it("an XML declaration, an Atom feed, an RDF feed, a BOM and white space before it", () => {
    for (const t of ['<?xml version="1.0" encoding="UTF-8"?>\n<rss', '<feed xmlns="http://www.w3.org/2005/Atom">', "<rdf:RDF xmlns:rdf=\"x\">", '\uFEFF  \n<rss version="2.0">']) expect(sniffPlainXml(doc("text/plain", t)), t).toBe("XML");
  });

  it("only a document shown as plain text, and only when its text starts like a feed: a note that mentions rss, an HTML page, JSON, an empty body", () => {
    for (const [type, t] of [
      ["text/plain", "my notes on <rss> feeds"],
      ["text/plain", "<html><body><rss>"],
      ["text/plain", '{"rss": true}'],
      ["text/plain", "<rssy version=1>"],
      ["text/plain", ""],
      ["text/html", '<rss version="2.0">'], // a page that says so is a page
      ["application/rss+xml", '<rss version="2.0">'], // the content type says it already
    ] as const)
      expect(sniffPlainXml(doc(type, t)), `${type} ${t}`).toBeUndefined();
    expect(sniffPlainXml(doc("text/plain", null))).toBeUndefined();
  });
});
