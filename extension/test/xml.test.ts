// @vitest-environment node
import { describe, expect, it } from "vitest";
import { getPath, parsePath } from "@hasat/shared";
import { findItemsPath } from "../src/core/netapi";
import { parseXml } from "../src/core/xml";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<!-- a feed -->
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>News &amp;amp; Views</title>
    <item>
      <title><![CDATA[Rock & <Roll>]]></title>
      <link>https://a.test/1?x=1&amp;y=2</link>
      <dc:creator>Ann</dc:creator>
      <media:thumbnail url="https://a.test/1.jpg" width="100"/>
      <guid isPermaLink="false">id-1</guid>
      <category>a</category><category>b</category>
    </item>
    <item>
      <title>Second &#38; &#x41; &lt;b&gt; &quot;q&quot; &apos;s&apos;</title>
      <link>https://a.test/2</link>
      <media:thumbnail url="https://a.test/2.jpg"/>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Papers</title>
  <link href="https://a.test/feed" rel="self"/>
  <entry><id>1</id><title>One</title><link href="https://a.test/1" rel="alternate"/><author><name>Ann</name></author></entry>
  <entry><id>2</id><title>Two</title><link href="https://a.test/2" rel="alternate"/><link href="https://a.test/2.pdf" rel="related"/></entry>
  <entry><id>3</id><title>Three</title></entry>
</feed>`;

describe("parseXml", () => {
  it("RSS: elements are objects, repeated siblings arrays, text-only elements strings, CDATA and entities decoded once", () => {
    const x = parseXml(RSS) as any;
    expect(x.rss["@version"]).toBe("2.0");
    expect(x.rss.channel.title).toBe("News &amp; Views"); // &amp;amp; is one level of XML escaping
    const [a, b] = x.rss.channel.item;
    expect(a.title).toBe("Rock & <Roll>");
    expect(a.link).toBe("https://a.test/1?x=1&y=2");
    expect(a["dc:creator"]).toBe("Ann");
    expect(a["media:thumbnail"]).toEqual({ "@url": "https://a.test/1.jpg", "@width": "100" });
    expect(a.guid).toEqual({ "@isPermaLink": "false", "#text": "id-1" });
    expect(a.category).toEqual(["a", "b"]);
    expect(b.title).toBe(`Second & A <b> "q" 's'`);
  });

  it("Atom: <link href rel/> is {@href, @rel}; findItemsPath picks feed.entry; a repeated link is an array", () => {
    const x = parseXml(ATOM) as any;
    expect(x.feed.link).toEqual({ "@href": "https://a.test/feed", "@rel": "self" });
    expect(x.feed.entry[1].link).toHaveLength(2);
    expect(findItemsPath(x)).toBe("$.feed.entry");
    expect(findItemsPath(parseXml(RSS))).toBe("$.rss.channel.item");
  });

  it("paths with a prefix or an @ resolve: $['dc:creator'], $['@href'], $.media:thumbnail.@url", () => {
    const x = parseXml(RSS);
    const a = (getPath(x, "$.rss.channel.item") as unknown[])[0];
    expect(getPath(a, "$['dc:creator']")).toBe("Ann");
    expect(getPath(a, "$.media:thumbnail.@url")).toBe("https://a.test/1.jpg");
    expect(getPath(a, "$['media:thumbnail']['@url']")).toBe("https://a.test/1.jpg");
    expect(parsePath("$['@href']")).toEqual(["@href"]);
  });

  it("an empty element is '', an element with children and stray text keeps #text, a DOCTYPE with a subset and processing instructions are skipped", () => {
    expect(parseXml(`<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><?pi data?><a><b/><c></c><d>x<e>1</e>y</d></a>`)).toEqual({ a: { b: "", c: "", d: { e: "1", "#text": "xy" } } });
  });

  it("a tag named like an Object property is a key, not a prototype", () => {
    const x = parseXml(`<a><__proto__>1</__proto__><constructor>2</constructor><constructor>3</constructor></a>`) as any;
    expect(Object.keys(x.a)).toEqual(["__proto__", "constructor"]);
    expect(x.a.constructor).toEqual(["2", "3"]);
  });

  it("an unknown entity stays as written; a code point out of range stays as written", () => {
    expect(parseXml(`<a>&nbsp;&#9999999999;</a>`)).toEqual({ a: "&nbsp;&#9999999999;" });
  });

  it("malformed input throws 'malformed XML at offset N' naming where it went wrong", () => {
    expect(() => parseXml("<a><b></a>")).toThrow("malformed XML at offset 6"); // </a> closes <b>
    expect(() => parseXml("<a><b>")).toThrow("malformed XML at offset 6"); // never closed
    expect(() => parseXml('<rss version="2.0"')).toThrow("malformed XML at offset 0");
    expect(() => parseXml("<a>x</a>trailing")).toThrow("malformed XML at offset 8");
    expect(() => parseXml("<a><!-- open")).toThrow("malformed XML at offset 3");
    expect(() => parseXml("<a><![CDATA[ open")).toThrow("malformed XML at offset 3");
    expect(() => parseXml("")).toThrow("malformed XML at offset 0"); // no element at all
  });

  it("a deep document does not blow the stack", () => {
    const n = 20_000;
    expect(() => parseXml("<a>".repeat(n) + "x" + "</a>".repeat(n))).not.toThrow();
  });
});
