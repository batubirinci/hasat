import { XML_START } from "@hasat/shared";

/**
 * "XML" when the browser shows the document as plain text and its text is an XML document: Chrome shows an RSS feed served as application/rss+xml
 * (news.ycombinator.com/rss) as text/plain with no XML viewer, so its content type says nothing. Only a plain-text document is looked at, and only
 * the start of its text (the same rule json mode uses to tell XML by its body).
 */
export function sniffPlainXml(doc: { contentType: string; body: { textContent: string | null } | null }): "XML" | undefined {
  return doc.contentType === "text/plain" && XML_START.test((doc.body?.textContent ?? "").slice(0, 2048)) ? "XML" : undefined;
}
