import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonCall } from "../src/ui/daemon";
import { setLang } from "../src/ui/i18n";

const TOKEN = "ab".repeat(32);
let status = "connected";
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ recipes: [] }), { status: 200 }));
vi.stubGlobal("chrome", {
  runtime: { sendMessage: async () => ({ status }) },
  storage: { local: { get: async () => ({ daemonToken: TOKEN, daemonPort: 17878 }) } },
});
vi.stubGlobal("fetch", fetchMock);

describe("daemonCall", () => {
  beforeEach(() => {
    status = "connected";
    fetchMock.mockClear();
  });
  afterAll(() => void vi.unstubAllGlobals());

  it("posts to the local API with the bearer token", async () => {
    expect(await daemonCall("list_recipes")).toEqual({ recipes: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:17878/api/list_recipes");
    expect(init).toMatchObject({ method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: "{}" });
  });

  it("never sends the token before the bridge has verified the daemon", async () => {
    status = "unauthorized";
    setLang("tr");
    await expect(daemonCall("list_recipes")).rejects.toThrow("Daemon'a bağlı değil — Hasat'ın bağlantı ayarlarından eşleştirin.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("surfaces the daemon's error", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "unknown recipe id x" }), { status: 400 }));
    await expect(daemonCall("get_recipe", { id: "x" })).rejects.toThrow("unknown recipe id x");
  });
});
