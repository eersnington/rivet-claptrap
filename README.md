# Claptraps

Background agents built on Effect Cluster and Rivet. Each agent, a claptrap, can search the web, read pages and images, run code, call MCP tools, keep notes, ask you questions and run routines on a schedule. Its steps stream to the browser live, and you can steer it during a run.

![A crowd of claptraps blink, follow the pointer, get dizzy when clicked and show what they are working on.](media/claptraps.gif)

The backend is Effect Cluster, with [`@rivet-dev/effect-cluster`](https://github.com/rivet-dev/rivet-effect-cluster) providing `Sharding`. Every entity and workflow instance is a Rivet Actor with its own SQLite. The frontend is [Effect UI](https://ui.effect.website/).

| A cited answer | An agent at work | A question for you |
| --- | --- | --- |
| ![A chat with a cited answer and source cards](media/chat.png) | ![An agent searching the web, with its live step](media/working.png) | ![A question docked above the composer, answered with the number keys](media/ask.png) |
| **A routine** | **MCP servers** | **Light theme** |
| ![A daily routine in the claptrap's schedule, with its next run time and a switch](media/routines.png) | ![Settings with the DeepWiki MCP server connected and its three tools listed](media/settings.png) | ![The routine chat in the light theme](media/light.png) |

Keys: `J`/`K` next and previous agent, `⌘K` switcher, `j`/`k` scroll, `1`–`5` answer a question, `,` Settings, `?` all keys. The keymap is in `web/src/keys.ts`.

## How it works

![The browser sends to the chat's Chat actor, which forwards to the Conversation entity. The entity starts one AgentRun workflow at a time; the run asks the Chat actor to make the model call, which streams to the Claude API and back to the browser, and sends MCP tool calls to the MCP servers.](media/architecture.svg)

- Enter during a run steers the agent at its next step. ⌘Enter queues the message for a new run.
- Stop ends the model call immediately. A tool call that is running finishes first.
- Status (working, waiting for you, next run, stopped, failed, idle) is derived from saved state, not stored.

## Idempotency

![A rerun or replayed request writes with the same key in one SQLite transaction. A new key saves the result; a saved key returns the first result.](media/idempotency.svg)

| Write | Key |
| --- | --- |
| Tool call (`save_note`, `schedule`, `ask_user`, …) | call id |
| Transcript entry, model reply | run + step |
| Steer | send id |
| Routine fire | `<routine>@<time>` |
| Run start | `<chat>.<run>` |
| Answer to a question | call id (first reply wins) |

## Capabilities

Each capability is a module in `server/capabilities/` with a toolkit, its handlers and a system prompt section. `registry.ts` merges them.

- **web**: Anthropic's server tools `web_search` and `web_fetch`.
- **code**: Anthropic's `code_execution` sandbox, for calculation and data work.
- **memory**: `save_note`, `recall_notes` and `list_notes`, stored in the entity's SQLite.
- **schedule**: `schedule({ task, at?, every? })`, `cancel_routine` and `list_routines`. A Cluster `DeliverAt` message fires each routine, which starts a run with its task through the inbox.
- **people**: `ask_user({ question, choices? })` parks the run on a `DurableDeferred` until you answer; `notify({ text })` sets the sidebar notice.
- **mcp**: tools from remote MCP servers added in Settings → MCP servers, connected with effect/ai's `McpClient` and named `<server>__<tool>`. The `McpServers` actor stores servers and tokens in its SQLite. Tokens are never sent to the browser. Each call runs in its own `Activity`.

## Run locally

Requirements: Node.js 22.18 or later, pnpm, and an Anthropic API key.

```sh
pnpm install
cp .env.example .env   # then set ANTHROPIC_API_KEY
pnpm build
pnpm start:local       # http://localhost:8131
```

`server/local.ts` starts a local Rivet Engine on port 6450 with its data in `.data/`. `pnpm typecheck` checks the whole app.

## Deploy

![One container runs the app, the actors and Effect Cluster. Browsers reach it over HTTPS. Rivet Cloud or a self-hosted engine keeps actor state, and the container calls the Claude API and your MCP servers.](media/deployment.svg)

### Rivet Cloud

`deploy` builds the `Dockerfile` and rolls it out. See [Deploy to Rivet Cloud](https://rivet.dev/docs/deploy/cloud/compute/).

```sh
pnpm dlx @rivetkit/cli login
pnpm dlx @rivetkit/cli link --org <org> --cluster <cluster>
pnpm dlx @rivetkit/cli cluster secret set ANTHROPIC_API_KEY
pnpm dlx @rivetkit/cli cluster secret set RIVET_ADMIN_TOKEN
pnpm dlx @rivetkit/cli deploy \
  --secret ANTHROPIC_API_KEY --secret RIVET_ADMIN_TOKEN \
  --env PUBLIC_RIVET_ENDPOINT=https://<cluster>-api.onrivet.dev \
  --env PUBLIC_RIVET_NAMESPACE=default
```

The cluster sets `RIVET_ENDPOINT`, `RIVET_TOKEN` and `RIVET_POOL`. The app reads:

| Variable | Use |
| --- | --- |
| `ANTHROPIC_API_KEY` | Model calls |
| `RIVET_ADMIN_TOKEN` | `/token` uses it to issue 15-minute browser tokens |
| `PUBLIC_RIVET_ENDPOINT`, `PUBLIC_RIVET_NAMESPACE` | Where the browser connects |
| `ANTHROPIC_MODEL` | Default model (optional) |
| `AGENT_MODEL_TIMEOUT` | Limit for one model call, default 120 seconds (optional) |

### Self-hosted Rivet Engine

Run the image as a node with `RIVET_ENDPOINT=https://<namespace>:<admin-token>@<engine-host>` and the variables above. Create the pool first. See [Self-host nodes](https://rivet.dev/docs/deploy/self-host/nodes/).

> [!WARNING]
> There is no auth. Anyone who can open the deployed URL gets a token and can use every agent and your Anthropic key. Keep the deployment private or add auth before you share it.

## Limits

- The sidebar's list of chats is stored in the browser. The chats are stored on the server.
- An attached image is at most 7.5 MB.
- Routines repeat every hour, day or week in fixed steps, so a daily routine drifts one hour across a daylight saving change.

## Acknowledgements

Heavily inspired by work like [Grok Bot](https://x.ai/bot), [Dusk.bot](https://dusk.bot/), and [OpenAI Dot](https://chatgpt.com/features/dots/)

## License

MIT
