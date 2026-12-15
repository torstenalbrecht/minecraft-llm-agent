**English** · [Deutsch](README.de.md)

<img src="assets/icon.svg" width="96" align="right" alt="">

# minecraft-llm-agent

An LLM (Claude or a local model via Ollama) plays Minecraft (Java Edition), and you watch in the browser. The bot connects to a server via **Mineflayer** like a normal player. An LLM decides what it does next via **tool calling**.

```
 Player chat / autopilot
          │  task
          ▼
   ┌─────────────┐   observation (text)  ┌──────────┐
   │   Agent     │ ────────────────────▶ │   LLM    │
   │   (loop)    │ ◀──────────────────── │ (Ollama) │
   └─────────────┘      tool calls       └──────────┘
          │  go_to, collect_block, craft, attack …
          ▼
   Mineflayer + Pathfinder ──▶ Minecraft server
```

## Quick start (everything in Docker)

```bash
cp .env.example .env
docker compose up -d minecraft ollama
docker compose exec ollama ollama pull qwen2.5:14b   # or another model with tool calling
docker compose up -d agent
docker compose logs -f agent
```

Open the dashboard: **http://localhost:3000**. Then connect to `localhost` with the Minecraft client (1.21.4) and type into the chat
(example tasks in German: collect 5 wood, build yourself a wooden pickaxe, follow me, stop):

```
!sammle 5 Holz
!bau dir eine Holzspitzhacke
!folge mir
!stop
```

Or whisper: `/msg LLMBot komm zu mir` ("come to me").

## With Claude (Anthropic) instead of Ollama

In `.env`:

```env
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
LLM_MODEL=claude-haiku-5-5      # or claude-sonnet-5-5 for better planning
```

Then `docker compose up -d minecraft agent` is enough. Ollama isn't needed.

The bot uses the native Messages API with tool use. The system prompt and tool definitions are cached via prompt caching. **Cost:** every step sends the task's history so far. A task with 25 steps means 25 API calls with a growing context. In autonomous mode new tasks run all the time. Set a spending limit in the Anthropic Console.

## Watching in the browser

The dashboard runs at **http://localhost:3000** and shows:

- **3D view** of the world around the bot (prismarine-viewer), with the planned path drawn in. The camera follows the bot at all times, even underground. Rotating and zooming with the mouse are preserved.
- **Live log:** the LLM's thoughts (purple), executed actions with results (yellow), chat, success/errors
- **Status:** health, hunger, position, dimension, day/night, tool in hand, inventory, current task with step progress
- **Campaign:** milestones with check marks, current stage, deaths, pause button
- **Usage:** LLM calls and tokens (with limit), saved skills and notes
- **Code:** for every `run_code` the written code can be expanded
- **Input field** for tasks and a stop button

The 3D view runs on its own port (3007) and is embedded via iframe, so both ports must be reachable.

**Making it reachable from outside (e.g. Cloudflare Tunnel):** set `WEB_PASSWORD`, otherwise anyone can give the bot commands. The password only protects the dashboard (port 3000). The 3D view (port 3007) is read-only but unprotected. Put both behind Cloudflare Access or Keycloak if that bothers you. Without further settings, the dashboard loads the 3D view from the same host via `VIEWER_PORT`. If it runs under its own domain, set `VIEWER_URL` (see below).

### Minecraft server resources

The server container is limited. All values can be changed in `.env`:

| Setting | Default | Effect |
|---|---|---|
| `MC_MEMORY` | `2G` | Java heap of the server |
| `MC_MEM_LIMIT` | `3g` | Hard memory limit of the container. The JVM needs about 1 GB beyond the heap, otherwise Docker kills the server. |
| `MC_CPUS` | `2` | CPU cores, fractions like `1.5` allowed |
| `MC_VIEW_DISTANCE` | `6` | View distance in chunks (Minecraft default 10). The 3D view also uses 6. |
| `MC_SIMULATION_DISTANCE` | `4` | Area in which mobs, plants and furnaces are active (default 10) |
| `MC_MAX_PLAYERS` | `4` | |
| `MC_MAX_WORLD_SIZE` | `10000` | World border as a radius in blocks. Limits how much world the bot generates and stores while exploring. For the campaign up to the dragon don't go below about 3000, otherwise the stronghold may lie outside. |

View and simulation distance reduce CPU load the most. Docker logs of all services are limited to 3 × 10 MB. `docker stats` shows usage.

### Ports and reachability

In `docker-compose.yml` all ports are published on `127.0.0.1` only, Ollama not at all. This matters because Docker opens published ports past host firewalls such as `ufw`.

| Setting (.env) | Default | Effect |
|---|---|---|
| `WEB_BIND` | `127.0.0.1` | Dashboard and 3D view |
| `MC_BIND` | `127.0.0.1` | Minecraft server (to watch with your own client) |

On a remote server you can reach everything via an SSH tunnel without opening a port:

```bash
ssh -L 3000:127.0.0.1:3000 -L 3007:127.0.0.1:3007 -L 25565:127.0.0.1:25565 your-server
```

With cloudflared as a container in the same Compose network you don't need any published ports at all: remove the `ports` block of the agent and point the tunnel at `http://agent:3000` and `http://agent:3007`.

Without Docker, dashboard and 3D view listen on all network interfaces (the 3D view library can't be bound to a single address). There, only the machine's firewall protects you.

### Dashboard and 3D view on separate domains

Example with Cloudflare Tunnel:

```env
VIEWER_URL=https://mc-view.example.com/
```

```yaml
# cloudflared config.yml
ingress:
  - hostname: mc.example.com        # dashboard
    service: http://localhost:3000
  - hostname: mc-view.example.com   # 3D view (WebSocket, works through the tunnel)
    service: http://localhost:3007
  - service: http_status:404
```

Notes:
- The page must be served over **https** if the dashboard is reachable via https. Otherwise the browser blocks the iframe as "mixed content".
- Two subdomains of the same domain, as above, are easiest. If the 3D view is behind a login (e.g. Cloudflare Access), the login cookies then apply to both pages. Many login pages can't be shown in an iframe, though. So sign in once via "open in its own tab"; after that the view also loads in the dashboard.
- With completely different domains, browsers often block cookies in the iframe. Without a login on the 3D view that doesn't matter.

## Without Docker

```bash
npm install
cp .env.example .env    # adjust MC_HOST, LLM_*
npm start
```

The server must have `online-mode=false` (with `MC_AUTH=offline`). For real servers set `MC_AUTH=microsoft`. Sign-in then works via a device code in the console.

When running directly on your own machine, preferably start with `CODE_ENABLED=false` (see Security).

## Playing through the game (campaign)

```env
MODE=campaign
CAMPAIGN_TARGET=diamond_pickaxe   # first realistic milestone; "dragon" = play all the way through
MAX_TOTAL_TOKENS=5000000          # cost brake
```

The bot works through a stage plan with 18 milestones:

> Wood → crafting table → wooden pickaxe → stone tools → furnace & coal → iron → iron gear → water bucket → diamonds → **diamond pickaxe** → obsidian → Nether → blaze rods → ender pearls → eyes of ender → stronghold → End → **Ender Dragon**

How it works:

- **Detection:** milestones are detected automatically from the game state (inventory, armour, dimension, blocks nearby, the dragon's death) and stored in `data/state.json`. Progress survives deaths and restarts.
- **Tasks:** for each stage the LLM gets a task with a strategy hint and the next goals. If it fails several times at the same stage, it is asked to choose a different approach.
- **Code as action:** with `run_code` the LLM writes its own Mineflayer JavaScript, e.g. for stairs down, branch mining, the portal or eyes of ender. The fixed tools are available in it as `actions.*`. That's how the agents that defeated the Ender Dragon worked too.
- **Skill library:** working code is saved with `save_skill` and can then be called as `skills.name(args)`, even after restarts. Usage and errors are counted so the LLM improves bad skills.
- **Memory:** notes (`remember`) for base, portal, dangers and stronghold, a journal of the last tasks and the deaths with place and cause. After a death the LLM is pointed to the items left behind.
- **Control:** `!pause` / `!weiter` (resume) in chat or the pause button in the dashboard. Your own task interrupts the campaign; afterwards it continues.

**Realistic expectations:** the diamond pickaxe is an ambitious but achievable goal. The way to the dragon is a long-term experiment with many hours of runtime, many deaths and considerable API costs. A local model manages the early stages; the Nether and the End need a strong model (e.g. `claude-sonnet-5-5`).

Start over: delete the volume or the `data/` folder. To keep only the skills: delete `data/state.json`.

### Security

The LLM runs code it wrote itself. `node:vm` is **not** a security boundary; the code may end up with the rights of the Node process. That's why the agent container is locked down: read-only file system (except `/data`), no Linux capabilities, memory and process limits. Don't run the bot with `CODE_ENABLED=true` directly on your machine, only in the container. With `CODE_ENABLED=false` only the fixed tools are available.

## Free play

`MODE=autonomous`: when no task is running, the bot sets itself the next sub-goal, without a fixed plan.

## The LLM's tools

| Tool | Function |
|---|---|
| `look_around` | Position, biome, time of day, HP/hunger, inventory, blocks & entities nearby |
| `go_to`, `go_to_entity`, `follow_player`, `explore` | Movement via pathfinding |
| `collect_block` | Mine blocks and pick up drops (`log` = any wood) |
| `craft` | Crafting, uses a nearby crafting table. Reports missing ingredients. |
| `smelt` | Smelt/cook in a furnace, places a furnace if needed and picks the fuel |
| `place_block`, `equip`, `attack`, `eat` | Place, equip, fight, eat |
| `run_code` | Run its own Mineflayer JavaScript (time limit, abort) |
| `save_skill` | Save proven code as a reusable skill |
| `remember` | Persistent note (places, dangers, plans) |
| `chat`, `stop`, `done` | Communication and flow control |

Perception additionally reports dimension, armour, enemies nearby and the nearest important blocks (ores, lava, water, portals, stronghold frames …).

Add new fixed skills in `src/tools.js`: `name`, `description`, JSON schema and `run(bot, args, ctx)`. The LLM sees them automatically.

Reflex without the LLM: with hunger < 14 the bot eats automatically while no task is running.

## Choosing a model

Reliable tool calling is what matters. Recommendations (not benchmarked against a real server):

- **local:** `qwen2.5:14b` (good compromise), `qwen2.5:7b` / `llama3.1:8b` (faster, makes more mistakes)
- **API:** any OpenAI-compatible endpoint (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`)

Small models lose the thread on long chains. Give them smaller tasks or set `MAX_STEPS` lower.

## Tests

```bash
npm test
```

The tests check the agent loop, code execution (time limit, abort, error lines), skills, milestone detection, persistence, context trimming, token budget, the translation to the Anthropic format (with a mocked API call) and the dashboard. No Minecraft server is needed for this.

## Project structure

```
src/index.js       bot start, chat control, autopilot, reconnect
src/agent.js       observe → LLM → tools → result loop
src/tools.js       skills (Mineflayer actions)
src/perception.js  game state → text
src/campaign.js    stage plan with milestone detection and strategy hints
src/coderunner.js  running LLM code (vm, time limit, abort, skills)
src/store.js       skill library and game state on disk
scripts/patch-viewer.cjs  camera tracking for the 3D view (runs after npm install)
src/llm.js         LLM clients: OpenAI-compatible (Ollama …) and Anthropic
src/dashboard.js   web dashboard (HTTP + server-sent events)
public/index.html  dashboard UI
```

## Ideas for later

- **Vision:** feed images from `prismarine-viewer` (headless) to Claude so it can judge buildings.
- **Persistent memory:** store journal, base coordinates and chest contents in SQLite/PostgreSQL.
- **Several bots** sharing stages (e.g. one collects blaze rods, one ender pearls) and coordinating via chat and shared notes.
- **Ready-made starter skills**, so the LLM doesn't have to write everything from scratch.
