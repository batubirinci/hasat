import { beforeEach, describe, expect, it, vi } from "vitest";
import { askCookies, cookieAnswer } from "../src/sw/cookies";

const created: { url?: string }[] = [];
let onRemoved: ((id: number) => void) | undefined;
let granted = true;
const getAll = vi.fn(async () => [{ name: "sid", value: "v", domain: ".shop.test", path: "/", secure: true, httpOnly: true, sameSite: "lax", hostOnly: false, session: false, storeId: "0", expirationDate: 2e9 }]);
vi.stubGlobal("chrome", {
  runtime: { getURL: (p: string) => `chrome-extension://id/${p}` },
  windows: {
    create: async (d: { url?: string }) => (created.push(d), { id: 5 }),
    remove: async () => {},
    onRemoved: { addListener: (f: (id: number) => void) => void (onRemoved = f), removeListener: () => void (onRemoved = undefined) },
  },
  permissions: { contains: async () => granted },
  cookies: { getAll },
});
const idOf = () => new URLSearchParams(created.at(-1)!.url!.split("#")[1]).get("id")!;

describe("askCookies", () => {
  beforeEach(() => {
    created.length = 0;
    getAll.mockClear();
    granted = true;
  });

  it("asks in a window (showing the host) and returns the cookies the URL would get after Allow once", async () => {
    const p = askCookies("https://www.shop.test/account?x=1");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(created[0].url).toMatch(/^chrome-extension:\/\/id\/confirm\.html#id=.+&host=www\.shop\.test$/);
    cookieAnswer(idOf(), true);
    await expect(p).resolves.toEqual({ granted: true, cookies: [{ name: "sid", value: "v", domain: ".shop.test", path: "/", secure: true, httpOnly: true, sameSite: "lax" }] });
    expect(getAll).toHaveBeenCalledWith({ url: "https://www.shop.test/account?x=1" });
  });

  it("Deny, closing the window or a refused permission → not granted, nothing read", async () => {
    const denied = askCookies("https://shop.test/");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    cookieAnswer(idOf(), false);
    await expect(denied).resolves.toEqual({ granted: false });
    const closed = askCookies("https://shop.test/");
    await vi.waitFor(() => expect(created).toHaveLength(2));
    onRemoved!(5);
    await expect(closed).resolves.toEqual({ granted: false });
    granted = false;
    const refused = askCookies("https://shop.test/");
    await vi.waitFor(() => expect(created).toHaveLength(3));
    cookieAnswer(idOf(), true);
    await expect(refused).resolves.toEqual({ granted: false });
    expect(getAll).not.toHaveBeenCalled();
  });

  it("refuses a non-http(s) URL before asking", async () => {
    for (const u of ["shop.test", "file:///etc/passwd", "javascript:alert(1)"]) await expect(askCookies(u)).rejects.toThrow(/invalid url/);
    expect(created).toHaveLength(0);
  });
});
