import { ConnectionState, VocalBridge } from "@vocalbridgeai/sdk";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const connectBtn = $<HTMLButtonElement>("connect");
const muteBtn = $<HTMLButtonElement>("mute");
const status = $<HTMLSpanElement>("status");
const log = $<HTMLDivElement>("log");

const sessionId = crypto.randomUUID();

const vb = new VocalBridge({
  auth: { tokenUrl: "/api/voice-token", body: { participant_name: "User" } },
  participantName: "User",
  sessionId,
  debug: true,
});

function addLine(role: string, text: string): void {
  const line = document.createElement("div");
  line.className = `line ${role}`;
  line.textContent = `${role === "user" ? "You" : role === "agent" ? "Voice" : "Claude"}: ${text}`;
  log.appendChild(line);
  log.scrollTop = log.scrollHeight;
}

vb.on("connectionStateChanged", (state) => {
  status.textContent = state;
  const connected = state === ConnectionState.Connected || state === ConnectionState.WaitingForAgent;
  connectBtn.textContent = state === ConnectionState.Disconnected ? "Start talking" : "Hang up";
  muteBtn.disabled = !connected;
});

vb.on("transcript", ({ role, text }) => addLine(role, text));
vb.on("error", (err) => addLine("system", `${err.code}: ${err.message}`));
vb.on("microphoneChanged", (enabled) => (muteBtn.textContent = enabled ? "Mute" : "Unmute"));

// The voice agent forwards each real question here; Claude (server-side) answers it.
vb.onAIAgentQuery(async (question) => {
  addLine("claude", "thinking...");
  const res = await fetch("/api/agent-query", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: question, sessionId }),
  });
  const data = (await res.json()) as { answer?: string; error?: string };
  const answer = data.answer ?? "Sorry, I hit an error answering that.";
  log.lastElementChild?.remove();
  addLine("claude", answer);
  return answer;
});

connectBtn.addEventListener("click", async () => {
  if (vb.state === ConnectionState.Disconnected) {
    connectBtn.disabled = true;
    try {
      await vb.connect();
    } catch (err) {
      addLine("system", err instanceof Error ? err.message : String(err));
    } finally {
      connectBtn.disabled = false;
    }
  } else {
    await vb.disconnect();
    void fetch("/api/session/end", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
  }
});

muteBtn.addEventListener("click", () => void vb.toggleMicrophone());
