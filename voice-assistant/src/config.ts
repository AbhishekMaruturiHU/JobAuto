import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { McpServerConfig, PermissionMode } from "@anthropic-ai/claude-agent-sdk";

try {
  // Node 22 can load .env without a dependency. Missing file is fine.
  process.loadEnvFile(resolve(process.cwd(), ".env"));
} catch {
  /* no .env present, rely on the shell environment */
}

const PERMISSION_MODES: PermissionMode[] = ["default", "acceptEdits", "bypassPermissions", "plan", "dontAsk", "auto"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

function env(name: string, fallback = ""): string {
  const v = process.env[name];
  return v === undefined || v === "" ? fallback : v;
}

function loadMcpConfig(path: string): Record<string, McpServerConfig> {
  if (!path) return {};
  const full = resolve(process.cwd(), path);
  if (!existsSync(full)) throw new Error(`ASSISTANT_MCP_CONFIG points to ${full}, which does not exist`);
  const parsed = JSON.parse(readFileSync(full, "utf8"));
  return parsed.mcpServers ?? parsed;
}

const permissionMode = env("ASSISTANT_PERMISSION_MODE", "default") as PermissionMode;
if (!PERMISSION_MODES.includes(permissionMode)) {
  throw new Error(`ASSISTANT_PERMISSION_MODE must be one of ${PERMISSION_MODES.join(", ")}`);
}
const effort = env("ASSISTANT_EFFORT", "low") as Effort;
if (!EFFORTS.includes(effort)) {
  throw new Error(`ASSISTANT_EFFORT must be one of ${EFFORTS.join(", ")}`);
}

export const config = {
  port: Number(env("PORT", "3000")),
  hosted: {
    // Hosted mode is on when a bearer token is configured; Vocal Bridge sends it as a static header.
    bearerToken: env("HOSTED_BEARER_TOKEN"),
    // Public HTTPS origin of this server (tunnel URL), used in the A2A agent card.
    publicUrl: env("HOSTED_PUBLIC_URL").replace(/\/+$/, ""),
    // Calls that carry no conversation id share one Claude session; reset it after this much silence.
    sharedSessionIdleMinutes: Number(env("HOSTED_SHARED_SESSION_IDLE_MINUTES", "30")),
    // What `message/send` returns: a completed Task with the answer as an artifact, or a plain Message.
    a2aResult: env("HOSTED_A2A_RESULT", "task") === "message" ? ("message" as const) : ("task" as const),
  },
  anthropicApiKey: env("ANTHROPIC_API_KEY"),
  vocalBridge: {
    apiKey: env("VOCAL_BRIDGE_API_KEY"),
    agentId: env("VOCAL_BRIDGE_AGENT_ID"),
    apiUrl: env("VOCAL_BRIDGE_API_URL", "https://vocalbridgeai.com"),
  },
  assistant: {
    name: env("ASSISTANT_NAME", "Jarvis"),
    model: env("ASSISTANT_MODEL") || undefined,
    effort,
    allowedTools: env("ASSISTANT_ALLOWED_TOOLS", "WebSearch,WebFetch,Read,Glob,Grep")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    permissionMode,
    cwd: resolve(env("ASSISTANT_WORKDIR", process.cwd())),
    maxTurns: Number(env("ASSISTANT_MAX_TURNS", "15")),
    maxBudgetUsd: Number(env("ASSISTANT_MAX_BUDGET_USD", "1")),
    timeoutMs: Number(env("ASSISTANT_TIMEOUT_MS", "90000")),
    mcpServers: loadMcpConfig(env("ASSISTANT_MCP_CONFIG")),
    // Load ~/.claude (your MCP servers, skills). Off = a lean context and a cheaper call.
    loadUserSettings: env("ASSISTANT_LOAD_USER_SETTINGS", "true").toLowerCase() !== "false",
  },
};

export function assertConfig(): void {
  const missing: string[] = [];
  if (!config.anthropicApiKey) missing.push("ANTHROPIC_API_KEY");
  if (!config.vocalBridge.apiKey) missing.push("VOCAL_BRIDGE_API_KEY");
  if (missing.length) {
    throw new Error(
      `Missing ${missing.join(" and ")}. Copy .env.example to .env and fill it in. ` +
        `ANTHROPIC_API_KEY must be a Console API key (sk-ant-...); a claude.ai login cannot be used here.`,
    );
  }
  if (!config.anthropicApiKey.startsWith("sk-ant-")) {
    throw new Error("ANTHROPIC_API_KEY does not look like a Console API key (expected it to start with sk-ant-).");
  }
}
