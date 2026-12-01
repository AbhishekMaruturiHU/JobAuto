import { query } from "@anthropic-ai/claude-agent-sdk";
import { config } from "./config.js";

const a = config.assistant;

const SYSTEM_PROMPT = `You are ${a.name}, a personal voice assistant working for one person: the user you are talking to.

Everything you say is converted to speech and read aloud, so write for the ear:
- Answer in one to three short sentences. Lead with the answer, then at most one detail.
- Plain spoken English only. No markdown, no bullet points, no headings, no code, no URLs unless the user asks for one.
- Say numbers, dates and units the way a person would say them out loud.
- If a request needs tools and will take more than a few seconds, say in one sentence what you are doing, then do it, and report the outcome in one or two sentences.
- If you cannot do something with the tools you have, say so plainly and suggest the closest thing you can do.
- If the user's words are ambiguous (speech recognition can garble names), ask one short clarifying question instead of guessing.

You keep context across the conversation. You are honest about what you did and did not do.`;

export interface AssistantAnswer {
  answer: string;
  claudeSessionId?: string;
  costUsd: number;
  turns: number;
  /** Set when the answer is a spoken fallback rather than Claude's reply. */
  error?: string;
}

/** Vocal Bridge session id -> Claude Agent SDK session id, so each voice call keeps one Claude conversation. */
const claudeSessions = new Map<string, string>();
/** Serialise questions per voice session; resuming the same Claude session concurrently would race. */
const queues = new Map<string, Promise<unknown>>();
/** Last time each voice session asked something, for idle expiry of shared sessions. */
const lastActivity = new Map<string, number>();

export function askAssistant(voiceSessionId: string, text: string): Promise<AssistantAnswer> {
  const previous = queues.get(voiceSessionId) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => runQuery(voiceSessionId, text));
  queues.set(voiceSessionId, run);
  const cleanup = () => {
    if (queues.get(voiceSessionId) === run) queues.delete(voiceSessionId);
  };
  run.then(cleanup, cleanup);
  return run;
}

async function runQuery(voiceSessionId: string, text: string): Promise<AssistantAnswer> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), a.timeoutMs);
  const resume = claudeSessions.get(voiceSessionId);

  let answer = "";
  let sessionId = resume;
  let costUsd = 0;
  let turns = 0;
  let errorNote: string | undefined;

  try {
    const stream = query({
      prompt: text,
      options: {
        systemPrompt: SYSTEM_PROMPT,
        model: a.model,
        effort: a.effort,
        allowedTools: a.allowedTools,
        permissionMode: a.permissionMode,
        cwd: a.cwd,
        maxTurns: a.maxTurns,
        maxBudgetUsd: a.maxBudgetUsd,
        mcpServers: a.mcpServers,
        resume,
        abortController: abort,
        // Your own ~/.claude settings (MCP servers, skills) but never a project's; or nothing, for a lean context.
        settingSources: a.loadUserSettings ? ["user"] : [],
      },
    });

    for await (const message of stream) {
      if (message.type === "system" && message.subtype === "init") {
        sessionId = message.session_id;
      } else if (message.type === "result") {
        sessionId = message.session_id;
        costUsd = message.total_cost_usd;
        turns = message.num_turns;
        if (message.subtype === "success") {
          answer = message.result.trim();
        } else {
          errorNote = `${message.subtype}: ${message.errors.join("; ")}`;
        }
      }
    }
  } catch (err) {
    // Never let a failure escape as a crash: the voice agent needs a sentence to speak.
    errorNote = abort.signal.aborted
      ? `timed out after ${a.timeoutMs} ms`
      : `sdk error: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    clearTimeout(timer);
  }

  if (sessionId) claudeSessions.set(voiceSessionId, sessionId);
  lastActivity.set(voiceSessionId, Date.now());

  if (!answer) {
    console.warn(`[assistant] no answer for session ${voiceSessionId}: ${errorNote ?? "empty result"}`);
    answer = spokenFallback(errorNote);
    return { answer, claudeSessionId: sessionId, costUsd, turns, error: errorNote ?? "empty result" };
  }
  return { answer, claudeSessionId: sessionId, costUsd, turns };
}

function spokenFallback(note?: string): string {
  if (note?.startsWith("error_max_turns")) return "That took more steps than I allow in one go. Can you break it into a smaller request?";
  if (note?.startsWith("error_max_budget_usd")) return "I stopped because that was about to cost more than my per-question limit.";
  if (note?.startsWith("timed out")) return "Sorry, that took too long and I stopped. Want me to try a narrower version?";
  if (note?.includes("authentication") || note?.includes("Invalid API key") || note?.includes("Not logged in")) {
    return "I could not reach Claude because my API key was rejected. Please check the key on the server.";
  }
  return "Sorry, something went wrong on my side while working on that. Could you ask again?";
}

export function forgetSession(voiceSessionId: string): void {
  claudeSessions.delete(voiceSessionId);
  lastActivity.delete(voiceSessionId);
}

/** Drop the Claude session behind `voiceSessionId` if it has been idle longer than `idleMs`. */
export function expireIfIdle(voiceSessionId: string, idleMs: number): boolean {
  const last = lastActivity.get(voiceSessionId);
  if (last !== undefined && Date.now() - last > idleMs && claudeSessions.has(voiceSessionId)) {
    forgetSession(voiceSessionId);
    return true;
  }
  return false;
}
