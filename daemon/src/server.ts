import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { EXTENSION_ID, type ToDaemon } from "@hasat/shared";
import { PAGE_TOOLS, TOOLS, type Deps } from "./api";
import { mcpKey } from "./config";

const MAX_BODY = 10 * 1024 * 1024;

export const errorText = (e: unknown) =>
  e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") : e instanceof Error ? e.message : String(e);

export const hmac = (key: string, msg: string) => createHmac("sha256", key).update(msg).digest("hex");
// both sides are 64 hex chars (token, HMAC-SHA256): anything else is rejected before timingSafeEqual, which throws on unequal lengths
const sameHex = (a: unknown, b: string) => typeof a === "string" && /^[a-f0-9]{64}$/.test(a) && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** 127.0.0.1 only. HTTP: bearer token. WebSocket /ext: extension origin + HMAC challenge/response (protocol.ts), both sides prove the token. */
export function startServer(d: Deps, onShutdown: () => void): Promise<{ close(): Promise<void> }> {
  mcpKey(d.cfg); // created now if missing, so the MCP server finds it; never handed to the extension
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });

  // MCP clients register while they are connected. After the last one leaves, and only if one had connected,
  // the daemon exits once nothing is scheduled — a daemon the masa started on its own is left running.
  let mcpClients = 0;
  let mcpSeen = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const idleExitMs = () => {
    const raw = process.env.HASAT_IDLE_EXIT_MIN;
    if (raw === undefined || raw === "") return 5 * 60_000;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n * 60_000 : 5 * 60_000;
  };
  const scheduled = () => {
    const list = d.store.listRecipes?.() ?? [];
    return list.some((r) => r.schedule?.enabled);
  };
  const busy = () => d.hub.busy("headless") || d.hub.busy("chrome");
  const clearIdle = () => {
    if (idle) clearTimeout(idle);
    idle = undefined;
  };
  const armIdle = () => {
    clearIdle();
    if (!mcpSeen || mcpClients > 0 || scheduled()) return;
    const wait = idleExitMs();
    idle = setTimeout(() => {
      idle = undefined;
      if (mcpClients > 0 || scheduled()) return;
      if (busy()) {
        idle = setTimeout(() => armIdle(), Math.max(wait, 1000));
        return;
      }
      onShutdown();
    }, wait);
  };

  const server = createServer((req, res) => {
    void (async () => {
      // DNS rebinding: a web page's request to evil.test that resolves to 127.0.0.1 still carries Host: evil.test
      if (req.headers.host !== `127.0.0.1:${d.cfg.port}` && req.headers.host !== `localhost:${d.cfg.port}`) return json(res, 403, { error: "forbidden host" });
      const auth = req.headers.authorization ?? "";
      const authorized = auth.startsWith("Bearer ") && sameHex(auth.slice(7), d.cfg.token);
      if (req.method === "GET" && req.url === "/health") return json(res, 200, authorized ? { ok: true, name: "hasat", instances: d.hub.list() } : { ok: true, name: "hasat" }); // name: tells an MCP client it is not a scraper61 daemon
      const m = /^\/api\/([a-z_]+)$/.exec(req.url ?? "");
      if (req.method !== "POST" || !m) return json(res, 404, { error: "not found" });
      if (!authorized) return json(res, 401, { error: "unauthorized" });
      if (m[1] === "shutdown") {
        json(res, 200, { ok: true });
        return void setImmediate(onShutdown);
      }
      if (m[1] === "mcp_hello") {
        mcpClients++;
        mcpSeen = true;
        clearIdle();
        return json(res, 200, { ok: true, clients: mcpClients });
      }
      if (m[1] === "mcp_bye") {
        mcpClients = Math.max(0, mcpClients - 1);
        armIdle();
        return json(res, 200, { ok: true, clients: mcpClients });
      }
      // own keys only: "constructor" and friends must not reach Object's
      const tool = Object.hasOwn(TOOLS, m[1]) ? TOOLS[m[1]] : Object.hasOwn(PAGE_TOOLS, m[1]) ? PAGE_TOOLS[m[1]] : undefined;
      if (!tool) return json(res, 404, { error: `unknown tool ${m[1]}` });
      try {
        const raw = await readBody(req);
        json(res, 200, await tool(d, raw ? JSON.parse(raw) : {}));
      } catch (e) {
        json(res, 400, { error: errorText(e) });
      }
    })();
  });

  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/ext" || req.headers.origin !== `chrome-extension://${EXTENSION_ID}`) return void socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const nonce = randomBytes(32).toString("hex");
      ws.send(JSON.stringify({ type: "challenge", nonce }));
      const timer = setTimeout(() => ws.close(4408, "hello timeout"), 5000);
      ws.once("message", (raw) => {
        clearTimeout(timer);
        let m: ToDaemon | null = null;
        try {
          m = JSON.parse(String(raw));
        } catch {
          // fall through to unauthorized
        }
        if (m?.type !== "hello" || !sameHex(m.mac, hmac(d.cfg.token, `ext|${nonce}`))) return ws.close(4401, "unauthorized");
        d.hub.attach(ws, m.instance === "headless" ? "headless" : "chrome", hmac(d.cfg.token, `daemon|${nonce}`));
      });
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", (e: NodeJS.ErrnoException) =>
      reject(e.code === "EADDRINUSE" ? new Error(`port ${d.cfg.port} is in use — is another Hasat daemon running? (run \`node daemon/dist/cli.mjs stop\` in the Hasat folder)`) : e),
    );
    server.listen(d.cfg.port, "127.0.0.1", () =>
      resolve({
        close: () =>
          new Promise<void>((done) => {
            for (const c of wss.clients) c.terminate();
            server.close(() => done());
            server.closeAllConnections();
          }),
      }),
    );
  });
}
