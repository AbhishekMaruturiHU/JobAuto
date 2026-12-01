import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { assertConfig, config } from "./config.js";
import { askAssistant, forgetSession } from "./assistant.js";
import { agentCard, checkBearer, handleA2A, handleNativeQuery, hostedEnabled } from "./hosted.js";

assertConfig();

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
};

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json"): void {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(payload);
}

/** Browser asks for a short-lived voice token; we hold the Vocal Bridge key server-side. */
async function voiceToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req);
  const headers: Record<string, string> = {
    "X-API-Key": config.vocalBridge.apiKey,
    "Content-Type": "application/json",
  };
  if (config.vocalBridge.agentId) headers["X-Agent-Id"] = config.vocalBridge.agentId;

  const upstream = await fetch(`${config.vocalBridge.apiUrl}/api/v1/token`, {
    method: "POST",
    headers,
    body: JSON.stringify({ participant_name: typeof body.participant_name === "string" ? body.participant_name : "User" }),
  });
  const text = await upstream.text();
  if (!upstream.ok) console.error(`[voice-token] Vocal Bridge returned ${upstream.status}: ${text}`);
  send(res, upstream.status, text);
}

/** Vocal Bridge (via the browser SDK) hands us a domain question; Claude answers it. */
async function agentQuery(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req);
  const question = typeof body.query === "string" ? body.query.trim() : "";
  const sessionId = typeof body.sessionId === "string" && body.sessionId ? body.sessionId : "default";
  if (!question) return send(res, 400, { error: "query is required" });

  console.log(`[query] (${sessionId}) ${question}`);
  const started = Date.now();
  const result = await askAssistant(sessionId, question);
  console.log(
    `[answer] (${sessionId}) ${Date.now() - started} ms, ${result.turns} turns, $${result.costUsd.toFixed(4)}: ${result.answer}`,
  );
  send(res, 200, result);
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const rel = pathname === "/" ? "index.html" : normalize(pathname).replace(/^(\.\.[/\\])+/, "").slice(1);
  const file = join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, "forbidden", "text/plain");
  try {
    const data = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    send(res, 404, "not found", "text/plain");
  }
}

/** Routes Vocal Bridge calls directly (phone calls and server-side delegation). */
async function hosted(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<boolean> {
  if (req.method === "GET" && (pathname === "/.well-known/agent-card.json" || pathname === "/.well-known/agent.json")) {
    send(res, 200, agentCard());
    return true;
  }
  const isA2A = pathname === "/a2a";
  const isNative = pathname === "/vocal-bridge/query";
  if (!isA2A && !isNative) return false;
  if (req.method !== "POST") {
    send(res, 405, "method not allowed", "text/plain");
    return true;
  }
  if (!hostedEnabled()) {
    send(res, 503, { error: "Hosted mode is off. Set HOSTED_BEARER_TOKEN in .env to enable it." });
    return true;
  }
  if (!checkBearer(req)) {
    console.warn(`[hosted] rejected ${pathname}: missing or wrong bearer token`);
    send(res, 401, { error: "unauthorized" });
    return true;
  }
  const body = await readJson(req);
  if (isA2A) await handleA2A(body, res);
  else await handleNativeQuery(body, res);
  return true;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (await hosted(req, res, url.pathname)) return;
    if (req.method === "POST" && url.pathname === "/api/voice-token") return await voiceToken(req, res);
    if (req.method === "POST" && url.pathname === "/api/agent-query") return await agentQuery(req, res);
    if (req.method === "POST" && url.pathname === "/api/session/end") {
      const body = await readJson(req);
      if (typeof body.sessionId === "string") forgetSession(body.sessionId);
      return send(res, 200, { ok: true });
    }
    if (req.method === "GET" && url.pathname === "/api/health") {
      return send(res, 200, { ok: true, model: config.assistant.model ?? "sdk-default", tools: config.assistant.allowedTools });
    }
    if (req.method === "GET") return await serveStatic(url.pathname, res);
    send(res, 405, "method not allowed", "text/plain");
  } catch (err) {
    console.error(`[server] ${req.method} ${url.pathname} failed:`, err);
    if (!res.headersSent) send(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(config.port, () => {
  console.log(`${config.assistant.name} is listening on http://localhost:${config.port}`);
  console.log(`  model: ${config.assistant.model ?? "Agent SDK default"}  effort: ${config.assistant.effort}`);
  console.log(`  auto-approved tools: ${config.assistant.allowedTools.join(", ")}  mode: ${config.assistant.permissionMode}`);
  console.log(`  working folder: ${config.assistant.cwd}`);
  if (hostedEnabled()) {
    const base = config.hosted.publicUrl || `http://localhost:${config.port}`;
    console.log(`  hosted mode ON: A2A at ${base}/a2a, native at ${base}/vocal-bridge/query (bearer token required)`);
    if (!config.hosted.publicUrl) console.log("  set HOSTED_PUBLIC_URL to your tunnel URL so the agent card advertises a reachable address");
  } else {
    console.log("  hosted mode off (set HOSTED_BEARER_TOKEN to let Vocal Bridge call this server directly, e.g. for phone calls)");
  }
});
