/**
 * Hosted mode: Vocal Bridge calls this server directly (no browser involved), which is how
 * phone calls reach the assistant. Two protocols are served:
 *
 *  - A2A (Agent2Agent) JSON-RPC at POST /a2a: `message/send` and `message/stream`.
 *    This is the openly specified protocol Vocal Bridge documents for hosted agents.
 *  - Vocal Bridge's native JSON contract at POST /vocal-bridge/query, handled best-effort
 *    because its body schema is not published. The handler accepts the common field names
 *    and logs each raw request so you can confirm the shape on the first call.
 *
 * Both are protected by a shared bearer token that Vocal Bridge sends as a static header.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { askAssistant, expireIfIdle, type AssistantAnswer } from "./assistant.js";
import { config } from "./config.js";

const SHARED_SESSION_KEY = "hosted:shared";
const A2A_PROTOCOL_VERSION = "0.3.0";

type Json = Record<string, unknown>;

// ---------- shared helpers ----------

export function hostedEnabled(): boolean {
  return Boolean(config.hosted.bearerToken);
}

export function checkBearer(req: IncomingMessage): boolean {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return token.length > 0 && token === config.hosted.bearerToken;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function obj(v: unknown): Json | undefined {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
}

/** Pick the first present string among several candidate keys, looking one level into `payload`/`metadata` too. */
function pick(body: Json, keys: string[]): string | undefined {
  for (const k of keys) {
    const direct = str(body[k]);
    if (direct) return direct;
  }
  for (const nested of ["payload", "metadata", "data", "context"]) {
    const inner = obj(body[nested]);
    if (!inner) continue;
    for (const k of keys) {
      const v = str(inner[k]);
      if (v) return v;
    }
  }
  return undefined;
}

const SESSION_KEYS = [
  "contextId", "context_id", "session_id", "sessionId", "room_name", "roomName",
  "call_id", "callId", "conversation_id", "conversationId", "caller", "from",
];

/** Decide which Claude conversation a hosted request belongs to. */
function resolveSessionKey(explicit: string | undefined): string {
  if (explicit) return `hosted:${explicit}`;
  // No conversation id at all: one shared session for this single-user assistant, reset after idling.
  const idleMs = config.hosted.sharedSessionIdleMinutes * 60_000;
  if (expireIfIdle(SHARED_SESSION_KEY, idleMs)) console.log("[hosted] shared session idle too long, starting fresh");
  return SHARED_SESSION_KEY;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

// ---------- A2A agent card ----------

export function agentCard(): Json {
  const base = config.hosted.publicUrl || "http://localhost:" + config.port;
  return {
    name: config.assistant.name,
    description: `Personal assistant powered by Claude. Answers questions, searches the web, reads files and uses the owner's connected tools.`,
    url: `${base}/a2a`,
    version: "1.0.0",
    protocolVersion: A2A_PROTOCOL_VERSION,
    preferredTransport: "JSONRPC",
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
    security: [{ bearer: [] }],
    skills: [
      {
        id: "assist",
        name: "Personal assistant",
        description: "Answer a spoken request from the owner using Claude and the configured tools.",
        tags: ["assistant", "voice"],
        examples: ["What is on my calendar tomorrow?", "Search the web for today's weather in Austin."],
      },
    ],
  };
}

// ---------- A2A JSON-RPC ----------

interface A2AMessage {
  kind?: "message";
  role?: string;
  parts?: Array<{ kind?: string; text?: string }>;
  messageId?: string;
  contextId?: string;
  taskId?: string;
  metadata?: Json;
}

function rpcError(id: unknown, code: number, message: string, data?: unknown): Json {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

function textOf(message: A2AMessage | undefined): string {
  return (message?.parts ?? [])
    .filter((p) => (p.kind ?? "text") === "text" && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("\n")
    .trim();
}

function answerArtifact(text: string): Json {
  return { artifactId: randomUUID(), name: "answer", parts: [{ kind: "text", text }] };
}

/** A finished Task whose single artifact is the spoken answer (the spec's primary result shape). */
function completedTask(text: string, contextId: string, taskId: string, history: Json[]): Json {
  return {
    kind: "task",
    id: taskId,
    contextId,
    status: { state: "completed", timestamp: new Date().toISOString() },
    artifacts: [answerArtifact(text)],
    history,
  };
}

function agentMessage(text: string, contextId: string, taskId?: string): Json {
  return {
    kind: "message",
    role: "agent",
    messageId: randomUUID(),
    contextId,
    ...(taskId ? { taskId } : {}),
    parts: [{ kind: "text", text }],
  };
}

export async function handleA2A(body: Json, res: ServerResponse): Promise<void> {
  const id = body.id;
  if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return send(res, 400, rpcError(id, -32600, "Invalid JSON-RPC request"));
  }
  const params = obj(body.params) ?? {};
  const message = obj(params.message) as A2AMessage | undefined;

  if (body.method !== "message/send" && body.method !== "message/stream") {
    return send(res, 200, rpcError(id, -32601, `Method not found: ${body.method}`));
  }
  const text = textOf(message);
  if (!text) {
    return send(res, 200, rpcError(id, -32602, "params.message must contain at least one text part"));
  }

  const contextId = str(message?.contextId) ?? randomUUID();
  const taskId = str(message?.taskId) ?? randomUUID();
  const metadata = obj(message?.metadata) ?? {};
  const sessionKey = resolveSessionKey(
    str(message?.contextId) ?? str(message?.taskId) ?? pick({ ...metadata, ...params }, SESSION_KEYS),
  );
  console.log(`[hosted a2a] ${body.method} (${sessionKey}) ${text}`);

  if (body.method === "message/send") {
    const result = await askAssistant(sessionKey, text);
    logAnswer(sessionKey, result);
    const userMessage = { ...(message as Json), kind: "message", contextId, taskId };
    const payload =
      config.hosted.a2aResult === "message"
        ? agentMessage(result.answer, contextId, taskId)
        : completedTask(result.answer, contextId, taskId, [userMessage]);
    return send(res, 200, { jsonrpc: "2.0", id, result: payload });
  }

  // message/stream: Server-Sent Events. Task -> artifact with the answer -> completed status (final).
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-store",
    connection: "keep-alive",
  });
  const emit = (result: Json) => res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`);
  const now = () => new Date().toISOString();

  emit({ kind: "task", id: taskId, contextId, status: { state: "working", timestamp: now() } });
  try {
    const result = await askAssistant(sessionKey, text);
    logAnswer(sessionKey, result);
    emit({ kind: "artifact-update", taskId, contextId, artifact: answerArtifact(result.answer), append: false, lastChunk: true });
    // The answer travels in the artifact only, so the final status carries no text that could be spoken twice.
    emit({ kind: "status-update", taskId, contextId, status: { state: "completed", timestamp: now() }, final: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    emit({
      kind: "status-update",
      taskId,
      contextId,
      status: { state: "failed", timestamp: now(), message: agentMessage(`Sorry, something went wrong: ${reason}`, contextId, taskId) },
      final: true,
    });
  }
  res.end();
}

// ---------- Vocal Bridge native contract (best effort) ----------

const QUERY_KEYS = ["query", "text", "question", "message", "input", "transcript", "content"];
const TURN_KEYS = ["turn_id", "turnId", "id"];
let nativeRequestsLogged = 0;

export async function handleNativeQuery(body: Json, res: ServerResponse): Promise<void> {
  if (nativeRequestsLogged < 5) {
    nativeRequestsLogged++;
    console.log(`[hosted native] raw request body (confirm the field names once): ${JSON.stringify(body)}`);
  }
  const text = pick(body, QUERY_KEYS);
  const turnId = pick(body, TURN_KEYS) ?? randomUUID();
  if (!text) {
    return send(res, 400, {
      error: `No question found. Looked for ${QUERY_KEYS.join(", ")} at the top level and under payload/metadata.`,
    });
  }
  const sessionKey = resolveSessionKey(pick(body, SESSION_KEYS));
  console.log(`[hosted native] (${sessionKey}) turn ${turnId}: ${text}`);

  const result = await askAssistant(sessionKey, text);
  logAnswer(sessionKey, result);
  // Superset of the likely expected shapes: flat fields plus the data-channel style envelope.
  send(res, 200, {
    turn_id: turnId,
    response: result.answer,
    text: result.answer,
    answer: result.answer,
    type: "client_action",
    action: "agent_response",
    payload: { turn_id: turnId, response: result.answer, sequence: 1 },
  });
}

function logAnswer(sessionKey: string, result: AssistantAnswer): void {
  console.log(
    `[hosted answer] (${sessionKey}) ${result.turns} turns, $${result.costUsd.toFixed(4)}${result.error ? `, fallback (${result.error})` : ""}: ${result.answer}`,
  );
}
