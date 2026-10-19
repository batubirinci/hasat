import { describe, expect, it } from "vitest";
import { DEFAULT_CONTACTS } from "@scraper61/shared";
import { contactsRow, findEmails, pageContacts, socialLinks, subPages } from "../src/core/contacts";
import { DESTRUCTIVE } from "../src/sw/crawl";

const parse = (h: string) => new DOMParser().parseFromString(h, "text/html");
const skip = (u: URL) => DESTRUCTIVE.test(u.pathname + u.search);

describe("findEmails", () => {
  it("finds the 5 patterns, lowercased and deduplicated", () => {
    const text = "Ada@Example.com, ada@example.com · bob (at) example (dot) org · cy[at]example[dot]net · dee at example dot io · EVE AT EXAMPLE DOT CO";
    expect(findEmails(text)).toEqual(["ada@example.com", "bob@example.org", "cy@example.net", "dee@example.io", "eve@example.co"]);
  });

  it("skips retina file names and non-addresses; domainFilters keeps those domains and their subdomains", () => {
    expect(findEmails("logo@2x.png icon@3x.webp me@localhost x@y.c")).toEqual([]);
    expect(findEmails("a@shop.test b@mail.shop.test c@other.test", ["shop.test"])).toEqual(["a@shop.test", "b@mail.shop.test"]);
  });
});

describe("socialLinks", () => {
  it("keeps profile links of the 8 platforms, never share / intent links", () => {
    const hrefs = [
      "https://www.linkedin.com/company/acme/",
      "https://twitter.com/intent/tweet?text=x",
      "https://x.com/acme",
      "https://www.facebook.com/sharer/sharer.php?u=x",
      "https://www.facebook.com/acme",
      "https://www.instagram.com/p/abc/",
      "https://instagram.com/acme/",
      "https://www.youtube.com/@acme",
      "https://www.tiktok.com/@acme",
      "https://github.com/acme",
      "https://github.com/login",
      "https://www.pinterest.com/acme/",
    ];
    expect(socialLinks(hrefs, {})).toEqual({
      linkedin: ["https://www.linkedin.com/company/acme"],
      twitter: ["https://x.com/acme"],
      facebook: ["https://www.facebook.com/acme"],
      instagram: ["https://instagram.com/acme"],
      youtube: ["https://www.youtube.com/@acme"],
      tiktok: ["https://www.tiktok.com/@acme"],
      github: ["https://github.com/acme"],
      pinterest: ["https://www.pinterest.com/acme"],
    });
  });

  it("only the chosen platforms, plus custom patterns as their own columns", () => {
    expect(socialLinks(["https://x.com/acme", "https://mastodon.social/@acme"], { platforms: ["twitter"], customPatterns: [{ name: "mastodon", pattern: "^https://mastodon\\.social/@\\w+" }] })).toEqual({
      twitter: ["https://x.com/acme"],
      mastodon: ["https://mastodon.social/@acme"],
    });
  });
});

describe("pageContacts / subPages / contactsRow", () => {
  it("reads text, mailto: and links of a page", () => {
    const doc = parse(`<body><p>Write to sales [at] shop [dot] test</p><a href="mailto:Info@Shop.test?subject=hi">mail</a><a href="https://x.com/shop">x</a><a href="/about">About</a></body>`);
    const r = pageContacts(doc, DEFAULT_CONTACTS);
    expect(r.emails.sort()).toEqual(["info@shop.test", "sales@shop.test"]);
    expect(r.social.twitter).toEqual(["https://x.com/shop"]);
    expect(r.links).toContain("https://shop.test/about");
  });

  it("sub-pages: same site, no logout/assets, contact-like first, capped, each once", () => {
    const seen = new Set<string>();
    const links = ["https://shop.test/a", "https://www.shop.test/contact#top", "https://other.test/x", "https://shop.test/logout", "https://shop.test/account?action=delete", "https://shop.test/a"];
    const o = { ...DEFAULT_CONTACTS, maxLinksPerPage: 2 };
    expect(subPages(links, "https://shop.test/", o, seen, skip)).toEqual(["https://www.shop.test/contact", "https://shop.test/a"]);
    expect(subPages(links, "https://shop.test/", o, seen, skip)).toEqual([]);
    expect(subPages(links, "https://shop.test/", { ...DEFAULT_CONTACTS, stayOnDomain: false }, new Set(), skip)).toContain("https://other.test/x");
  });

  it("one row per start URL", () => {
    const pages = [
      { emails: ["a@s.test"], social: { linkedin: ["https://linkedin.com/in/a"] }, links: [] },
      { emails: ["a@s.test", "b@s.test"], social: { linkedin: [] }, links: [] },
    ];
    expect(contactsRow("https://s.test", pages, { ...DEFAULT_CONTACTS, platforms: ["linkedin"] })).toEqual({ _url: "https://s.test", emails: "a@s.test; b@s.test", linkedin: "https://linkedin.com/in/a", pages_scanned: "2" });
  });
});
