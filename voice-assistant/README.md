# Voice assistant: Vocal Bridge + Claude

A personal voice assistant you talk to in the browser. [Vocal Bridge](https://vocalbridgeai.com)
handles the microphone, speech recognition, turn-taking and the spoken voice. Every real
question is handed to Claude, running on your machine through the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview), with tools such as
web search, file access and any MCP servers you add.

```
browser mic ──▶ Vocal Bridge voice agent ──▶ "query_agent" ──▶ this server ──▶ Claude Agent SDK
browser speaker ◀── spoken reply ◀────────── "agent_response" ◀── answer text ◀── (tools, MCP)
```

The browser page keeps one `sessionId` per call; the server maps it to one Claude session,
so follow-up questions keep their context.

**Hosted mode** removes the browser from the loop: Vocal Bridge calls this server directly
over HTTPS, which is how a phone number reaches the assistant. See
[Phone calls (hosted mode)](#phone-calls-hosted-mode).

## How billing works (read this first)

Anthropic does not allow a claude.ai login or a Pro/Max OAuth token to be used in your own
apps, including ones built on the Agent SDK ([docs](https://code.claude.com/docs/en/agent-sdk/overview#get-started)).
This project therefore authenticates with a **Console API key**.

If you are on **Claude Max, Ultra or Team**, your plan includes monthly API credits that pay
for exactly this kind of use. Link your plan to a Console organization from your plan's
billing page, then create an API key in that organization
([how it works](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)).
Those credits cannot be spent inside Claude Code or the Claude apps, and unused credits do
not roll over, so a voice assistant is a good use for them.

If you are on **Pro or Free**, there are no included credits. You need to add API credit at
https://platform.claude.com/ and pay standard API rates.

## Setup

1. **Vocal Bridge account and agent.** Sign up at https://vocalbridgeai.com (free tier, no
   card). Open your agent in the dashboard and copy its agent-scoped API key.

2. **Point the voice agent at Claude.** Install the CLI and turn on AI Agent Integration.
   Leave the endpoint URL empty: queries then travel over the browser data channel to this
   server, so nothing has to be exposed to the internet.

   ```bash
   pip install vocal-bridge
   vb auth login vb_your_key_here
   vb prompt set --file vocal-bridge-prompt.txt
   vb config set --ai-agent-enabled true \
                 --ai-agent-verbatim true \
                 --ai-agent-description "A personal assistant powered by Claude. Send it every request except greetings." \
                 --ai-agent-late-responses speak
   vb config show
   ```

   `--ai-agent-verbatim true` makes the voice speak Claude's words as written instead of
   paraphrasing them. The same settings exist in the dashboard under the agent's
   AI Agent Integration section if you prefer clicking.

3. **Keys.**

   ```bash
   cp .env.example .env
   # fill in ANTHROPIC_API_KEY (sk-ant-...) and VOCAL_BRIDGE_API_KEY (vb_...)
   ```

4. **Run.**

   ```bash
   npm install
   npm start
   ```

   Open http://localhost:3000, click **Start talking**, allow the microphone, and speak.
   Browsers allow microphone access on `localhost` without HTTPS.

## What the assistant can do

Out of the box it can search and read the web and read files under the working folder.
It cannot change files or run commands until you allow that. All settings live in `.env`:

| Setting | Default | Meaning |
|---|---|---|
| `ASSISTANT_ALLOWED_TOOLS` | `WebSearch,WebFetch,Read,Glob,Grep` | Tools that run without asking. Add `Bash,Edit,Write` to let it act. |
| `ASSISTANT_PERMISSION_MODE` | `default` | Anything not allowed is denied. `acceptEdits` also auto-approves file edits. |
| `ASSISTANT_WORKDIR` | this folder | Folder the assistant may read and, if allowed, change. |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | Model alias or id. Empty uses the Agent SDK default. |
| `ASSISTANT_EFFORT` | `low` | Reasoning depth. `low` keeps spoken replies quick. |
| `ASSISTANT_MAX_BUDGET_USD` | `1.00` | Hard cap per spoken question. |
| `ASSISTANT_TIMEOUT_MS` | `90000` | Give up and apologise after this long. |
| `ASSISTANT_MCP_CONFIG` | empty | Path to a JSON file with `mcpServers` (Gmail, calendar, Notion, your own). |
| `ASSISTANT_LOAD_USER_SETTINGS` | `true` | Also load your `~/.claude` MCP servers and skills. `false` gives a leaner, cheaper context. |
| `ASSISTANT_NAME` | `Jarvis` | What it calls itself. |

By default the server also loads your own `~/.claude` user settings, so MCP servers and
skills you already use in Claude Code are available to the assistant. Each of those adds to
the context Claude reads on every question, which is what drives the per-question cost, so
turn it off with `ASSISTANT_LOAD_USER_SETTINGS=false` if you only want the tools above.

### Giving it more to do

Create `mcp.json` and set `ASSISTANT_MCP_CONFIG=mcp.json`:

```json
{
  "mcpServers": {
    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/you/Documents"] },
    "my-crm": { "type": "http", "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer ..." } }
  }
}
```

Then ask by voice: "check my calendar for tomorrow", "draft a reply to the last email from
Sam", "what changed in the repo this week".

## Phone calls (hosted mode)

For phone calls there is no browser page, so Vocal Bridge has to reach this server itself.
The server speaks [A2A](https://a2a-protocol.org/v0.3.0/specification/) (Agent2Agent,
version 0.3), the open protocol Vocal Bridge documents for hosted agents, at `POST /a2a`,
and publishes an agent card at `/.well-known/agent-card.json`. Requests must carry a bearer
token you choose.

1. **Turn hosted mode on.** In `.env`:

   ```bash
   HOSTED_BEARER_TOKEN=$(openssl rand -hex 32)   # paste the value, keep it secret
   HOSTED_PUBLIC_URL=https://your-tunnel-host     # filled in at step 2
   ```

2. **Expose the server over HTTPS.** Any tunnel works. With Cloudflare's free quick tunnel:

   ```bash
   npm start                                   # in one terminal
   cloudflared tunnel --url http://localhost:3000   # in another; prints https://xxxx.trycloudflare.com
   ```

   Put that origin in `HOSTED_PUBLIC_URL` and restart. ngrok (`ngrok http 3000`) or a real
   deployment behind HTTPS work the same way. Quick-tunnel URLs change on every restart, so
   use a named tunnel or a hosted deployment once you rely on it.

3. **Point the Vocal Bridge agent at the endpoint** (same token as step 1):

   ```bash
   vb config set --ai-agent-enabled true --ai-agent-verbatim true      --ai-agent-url "https://xxxx.trycloudflare.com/a2a"      --ai-agent-protocol a2a --ai-agent-a2a-method message/send      --ai-agent-header "Authorization=Bearer <your HOSTED_BEARER_TOKEN>"      --ai-agent-late-responses speak
   vb ai-agent test --mode endpoint "What day is it tomorrow?"   # round-trips through your server
   ```

   `message/stream` is also supported; switch to it (and `--ai-agent-response-mode multiple`)
   if you want Vocal Bridge to see a working status before the answer arrives.

4. **Give the agent a phone number.** Phone deployment needs a paid Vocal Bridge plan:

   ```bash
   vb config set --deploy-targets both   # or: phone
   vb agent                              # shows the number once provisioning finishes
   ```

   Call the number and talk. The browser page keeps working at the same time.

**Conversation memory on the phone.** Each A2A request carries a `contextId`; the server
keeps one Claude session per `contextId`, so a call keeps its context. If a request arrives
with no conversation id at all, it falls into one shared session that resets after
`HOSTED_SHARED_SESSION_IDLE_MINUTES` of silence, which for a single-user assistant means
"the same conversation if you call back soon".

**Native format.** Vocal Bridge also offers its own JSON contract (`--ai-agent-protocol http`),
but its request body is not publicly documented. `POST /vocal-bridge/query` accepts the
likely field names (`query`, `turn_id`, `session_id`, at the top level or under `payload`)
and logs the raw body of the first few requests so you can confirm. Prefer A2A, which is
fully specified and tested here.

**Security.** Hosted routes refuse requests without the bearer token, the agent card is the
only public route, and the token is never logged. Keep `ASSISTANT_ALLOWED_TOOLS` tight on a
phone-reachable assistant: anyone who dials the number talks to it, so add a greeting that
makes that clear and keep write tools off unless you also add caller screening.

## Project layout

```
src/config.ts         reads .env, validates settings
src/assistant.ts      Claude Agent SDK call, one session per voice call, spoken fallbacks
src/server.ts         static page, /api/voice-token (keeps the Vocal Bridge key server-side),
                      /api/agent-query (Claude answers), /api/session/end, hosted routes
src/hosted.ts         hosted mode: A2A JSON-RPC (message/send, message/stream), agent card,
                      native-format handler, bearer auth, per-call session mapping
public/app.ts         browser: Vocal Bridge SDK, mic, transcript, onAIAgentQuery -> server
vocal-bridge-prompt.txt  prompt for the voice agent so it defers to Claude
```

`npm run typecheck` checks the TypeScript. `npm run dev` restarts the server on changes.

## Known limits

- Vocal Bridge's free tier limits usage and the number of agents. Creating extra agents and
  phone calls need a paid Vocal Bridge plan.
- Long tasks: the voice agent waits a bounded time for an answer. Keep
  `ASSISTANT_TIMEOUT_MS` in step with the timeout configured on the Vocal Bridge agent, and
  set late responses to `speak` so a slow answer is still read out.
- Hosted mode was tested here against the A2A 0.3 specification, not against a live Vocal
  Bridge phone call, so run `vb ai-agent test --mode endpoint` first and watch the server log.
- The cost printed per answer is the Agent SDK's running total for that Claude session, not
  the cost of the single question.
