import type { SessionCookie } from "@scraper61/shared";

const DOMAIN = /^(localhost|(?:[a-z0-9-]+\.)+[a-z0-9-]+)$/i;
const answers = new Map<string, (allow: boolean) => void>();

/** confirm.html's answer for request id. */
export function cookieAnswer(id: string, allow: boolean): void {
  answers.get(id)?.(allow);
}

/**
 * Asks the user in a small extension window whether the headless scraper may use their session on domain. "Allow once"
 * requests the optional cookies permission (the click is the gesture) and returns the domain's cookies. Deny, closing the
 * window or no answer within 2 minutes → granted: false. Nothing is stored.
 */
export async function askCookies(domain: string): Promise<{ granted: boolean; cookies?: SessionCookie[] }> {
  if (!DOMAIN.test(domain)) throw new Error(`invalid domain ${domain}`);
  const id = crypto.randomUUID();
  const url = chrome.runtime.getURL(`confirm.html#id=${id}&domain=${encodeURIComponent(domain)}`);
  const win = await chrome.windows.create({ url, type: "popup", width: 460, height: 260, focused: true });
  const allow = await new Promise<boolean>((resolve) => {
    const closed = (wid: number) => {
      if (wid === win?.id) done(false);
    };
    const timer = setTimeout(() => done(false), 120_000);
    function done(v: boolean) {
      answers.delete(id);
      chrome.windows.onRemoved.removeListener(closed);
      clearTimeout(timer);
      resolve(v);
    }
    answers.set(id, done);
    chrome.windows.onRemoved.addListener(closed);
  });
  if (win?.id !== undefined) await chrome.windows.remove(win.id).catch(() => {});
  if (!allow || !(await chrome.permissions.contains({ permissions: ["cookies"] }))) return { granted: false };
  const cookies = await chrome.cookies.getAll({ domain });
  return { granted: true, cookies: cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })) };
}
