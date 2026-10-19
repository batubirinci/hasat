import type { SessionCookie } from "@scraper61/shared";

const answers = new Map<string, (allow: boolean) => void>();

/** confirm.html's answer for request id. */
export function cookieAnswer(id: string, allow: boolean): void {
  answers.get(id)?.(allow);
}

/**
 * Asks the user in a small extension window whether the headless scraper may use their session on target's host. "Allow
 * once" requests the optional cookies permission (the click is the gesture) and returns exactly the cookies Chrome would
 * send to target. Deny, closing the window or no answer within 2 minutes → granted: false. Nothing is stored.
 */
export async function askCookies(target: string): Promise<{ granted: boolean; cookies?: SessionCookie[] }> {
  let host = "";
  try {
    const u = new URL(target);
    if (/^https?:$/.test(u.protocol)) host = u.hostname;
  } catch {
    // not a URL
  }
  if (!host) throw new Error(`invalid url ${target}`);
  const id = crypto.randomUUID();
  const url = chrome.runtime.getURL(`confirm.html#id=${id}&host=${encodeURIComponent(host)}`);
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
  const cookies = await chrome.cookies.getAll({ url: target });
  return { granted: true, cookies: cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })) };
}
