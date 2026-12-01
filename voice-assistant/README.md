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

## Project layout

```
src/config.ts         reads .env, validates settings
src/assistant.ts      Claude Agent SDK call, one session per voice call, spoken fallbacks
src/server.ts         static page, /api/voice-token (keeps the Vocal Bridge key server-side),
                      /api/agent-query (Claude answers), /api/session/end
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
- Hosted mode (Vocal Bridge calling a public HTTPS endpoint instead of the browser) is not
  wired up yet. It would let the assistant work over a phone number.
