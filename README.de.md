[English](README.md) · **Deutsch**

<img src="assets/icon.svg" width="96" align="right" alt="">

# minecraft-llm-agent

Ein LLM (Claude oder ein lokales Modell über Ollama) spielt Minecraft (Java Edition), und du schaust im Browser zu. Der Bot verbindet sich über **Mineflayer** wie ein normaler Spieler mit einem Server. Ein LLM entscheidet per **Tool-Calling**, was er als Nächstes tut.

```
 Spieler-Chat / Autopilot
          │  Auftrag
          ▼
   ┌─────────────┐   Beobachtung (Text)  ┌──────────┐
   │   Agent     │ ────────────────────▶ │   LLM    │
   │ (Schleife)  │ ◀──────────────────── │ (Ollama) │
   └─────────────┘     Tool-Calls        └──────────┘
          │  go_to, collect_block, craft, attack …
          ▼
   Mineflayer + Pathfinder ──▶ Minecraft-Server
```

## Schnellstart (alles in Docker)

```bash
cp .env.example .env
docker compose up -d minecraft ollama
docker compose exec ollama ollama pull qwen2.5:14b   # oder ein anderes Modell mit Tool-Calling
docker compose up -d agent
docker compose logs -f agent
```

Dashboard öffnen: **http://localhost:3000**. Dann mit dem Minecraft-Client (1.21.4) auf `localhost` verbinden und in den Chat schreiben:

```
!sammle 5 Holz
!bau dir eine Holzspitzhacke
!folge mir
!stop
```

Oder flüstern: `/msg LLMBot komm zu mir`.

## Mit Claude (Anthropic) statt Ollama

In der `.env`:

```env
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
LLM_MODEL=claude-haiku-5-5      # oder claude-sonnet-5-5 für bessere Planung
```

Dann reicht `docker compose up -d minecraft agent`. Ollama wird nicht gebraucht.

Der Bot nutzt die native Messages-API mit Tool-Use. System-Prompt und Tool-Definitionen werden per Prompt-Caching zwischengespeichert. **Kosten:** Jeder Schritt schickt den bisherigen Verlauf des Auftrags mit. Ein Auftrag mit 25 Schritten sind also 25 API-Aufrufe mit wachsendem Kontext. Im autonomen Modus laufen ständig neue Aufträge. Leg in der Anthropic-Console ein Ausgabenlimit fest.

## Zuschauen im Browser

Das Dashboard läuft auf **http://localhost:3000** und zeigt:

- **3D-Ansicht** der Welt um den Bot (prismarine-viewer), mit eingezeichnetem geplanten Laufweg. Die Kamera folgt dem Bot ständig, auch unter Tage. Drehen und Zoomen mit der Maus bleiben erhalten.
- **Live-Log:** Gedanken des LLM (violett), ausgeführte Aktionen mit Ergebnis (gelb), Chat, Erfolg/Fehler
- **Status:** Leben, Hunger, Position, Dimension, Tag/Nacht, Werkzeug in der Hand, Inventar, aktueller Auftrag mit Schrittfortschritt
- **Kampagne:** Meilensteine mit Häkchen, aktuelle Etappe, Tode, Pause-Knopf
- **Verbrauch:** LLM-Aufrufe und Tokens (mit Limit), gespeicherte Skills und Notizen
- **Code:** Bei jedem `run_code` lässt sich der geschriebene Code aufklappen
- **Eingabefeld** für Aufträge und einen Stop-Knopf

Die 3D-Ansicht läuft auf einem eigenen Port (3007) und wird per iframe eingebettet. Beide Ports müssen also erreichbar sein.

**Von außen erreichbar machen (z. B. Cloudflare Tunnel):** `WEB_PASSWORD` setzen, sonst kann jeder dem Bot Befehle geben. Das Passwort schützt nur das Dashboard (Port 3000). Die 3D-Ansicht (Port 3007) ist nur lesend, aber ungeschützt. Lege beide hinter Cloudflare Access oder Keycloak, wenn das stört. Ohne weitere Einstellung lädt das Dashboard die 3D-Ansicht vom gleichen Host über `VIEWER_PORT`. Läuft sie unter einer eigenen Domain, setzt du `VIEWER_URL` (siehe unten).

### Ressourcen des Minecraft-Servers

Der Server-Container ist begrenzt. Alle Werte lassen sich in der `.env` ändern:

| Einstellung | Standard | Wirkung |
|---|---|---|
| `MC_MEMORY` | `2G` | Java-Heap des Servers |
| `MC_MEM_LIMIT` | `3g` | Harte Speichergrenze des Containers. Die JVM braucht etwa 1 GB über den Heap hinaus, sonst beendet Docker den Server. |
| `MC_CPUS` | `2` | CPU-Kerne, auch Bruchteile wie `1.5` |
| `MC_VIEW_DISTANCE` | `6` | Sichtweite in Chunks (Minecraft-Standard 10). Die 3D-Ansicht nutzt ebenfalls 6. |
| `MC_SIMULATION_DISTANCE` | `4` | Bereich, in dem Mobs, Pflanzen und Öfen aktiv sind (Standard 10) |
| `MC_MAX_PLAYERS` | `4` | |
| `MC_MAX_WORLD_SIZE` | `10000` | Weltgrenze als Radius in Blöcken. Begrenzt, wie viel Welt der Bot beim Erkunden erzeugt und speichert. Für die Kampagne bis zum Drachen nicht unter ca. 3000 gehen, sonst kann die Festung außerhalb liegen. |

Sichtweite und Simulationsdistanz senken die CPU-Last am stärksten. Die Docker-Logs aller Dienste sind auf 3 × 10 MB begrenzt. Den Verbrauch zeigt `docker stats`.

### Ports und Erreichbarkeit

Im `docker-compose.yml` sind alle Ports nur auf `127.0.0.1` veröffentlicht, Ollama gar nicht. Das ist wichtig, weil Docker veröffentlichte Ports an Host-Firewalls wie `ufw` vorbei freigibt.

| Einstellung (.env) | Standard | Wirkung |
|---|---|---|
| `WEB_BIND` | `127.0.0.1` | Dashboard und 3D-Ansicht |
| `MC_BIND` | `127.0.0.1` | Minecraft-Server (zum Zuschauen mit dem eigenen Client) |

Auf einem entfernten Server erreichst du alles per SSH-Tunnel, ohne einen Port zu öffnen:

```bash
ssh -L 3000:127.0.0.1:3000 -L 3007:127.0.0.1:3007 -L 25565:127.0.0.1:25565 dein-server
```

Mit cloudflared als Container im selben Compose-Netz brauchst du gar keine veröffentlichten Ports: den `ports`-Block beim Agenten entfernen und den Tunnel auf `http://agent:3000` und `http://agent:3007` zeigen lassen.

Ohne Docker lauschen Dashboard und 3D-Ansicht auf allen Netzwerkschnittstellen (die Bibliothek der 3D-Ansicht lässt sich nicht auf eine Adresse begrenzen). Dort schützt dich nur die Firewall des Rechners.

### Dashboard und 3D-Ansicht auf getrennten Domains

Beispiel mit Cloudflare Tunnel:

```env
VIEWER_URL=https://mc-view.example.com/
```

```yaml
# cloudflared config.yml
ingress:
  - hostname: mc.example.com        # Dashboard
    service: http://localhost:3000
  - hostname: mc-view.example.com   # 3D-Ansicht (WebSocket, funktioniert über den Tunnel)
    service: http://localhost:3007
  - service: http_status:404
```

Hinweise:
- Die Seite muss über **https** laufen, wenn das Dashboard per https erreichbar ist. Sonst blockiert der Browser das iframe als „Mixed Content“.
- Am einfachsten sind zwei Subdomains derselben Domain wie oben. Läuft die 3D-Ansicht hinter einem Login (z. B. Cloudflare Access), gelten die Login-Cookies dann für beide Seiten. Viele Login-Seiten lassen sich aber nicht im iframe anzeigen. Melde dich deshalb einmal über „in eigenem Tab öffnen“ an, danach lädt die Ansicht auch im Dashboard.
- Bei komplett verschiedenen Domains blockieren Browser oft Cookies im iframe. Ohne Login auf der 3D-Ansicht ist das egal.

## Ohne Docker

```bash
npm install
cp .env.example .env    # MC_HOST, LLM_* anpassen
npm start
```

Der Server muss `online-mode=false` haben (bei `MC_AUTH=offline`). Für echte Server `MC_AUTH=microsoft` setzen. Der Login läuft dann per Device-Code in der Konsole.

Direkt auf dem eigenen Rechner am besten mit `CODE_ENABLED=false` starten (siehe Sicherheit).

## Spiel durchspielen (Kampagne)

```env
MODE=campaign
CAMPAIGN_TARGET=diamond_pickaxe   # erster realistischer Meilenstein; "dragon" = ganz durchspielen
MAX_TOTAL_TOKENS=5000000          # Kostenbremse
```

Der Bot arbeitet einen Etappenplan mit 18 Meilensteinen ab:

> Holz → Werkbank → Holzspitzhacke → Steinwerkzeug → Ofen & Kohle → Eisen → Eisenausrüstung → Wassereimer → Diamanten → **Diamantspitzhacke** → Obsidian → Nether → Lohenruten → Enderperlen → Enderaugen → Festung → End → **Enderdrache**

So funktioniert es:

- **Erkennung:** Meilensteine werden automatisch am Spielzustand erkannt (Inventar, Rüstung, Dimension, Blöcke in der Nähe, Tod des Drachen) und in `data/state.json` gespeichert. Der Fortschritt bleibt bei Tod und Neustart erhalten.
- **Aufträge:** Zu jeder Etappe bekommt das LLM einen Auftrag mit Strategie-Hinweis und den nächsten Zielen. Scheitert es mehrfach an derselben Etappe, wird es aufgefordert, einen anderen Ansatz zu wählen.
- **Code als Aktion:** Mit `run_code` schreibt das LLM eigenes Mineflayer-JavaScript, etwa für Treppen nach unten, Branch-Mining, das Portal oder Enderaugen. Darin stehen die festen Werkzeuge als `actions.*` zur Verfügung. So haben auch die Agenten gearbeitet, die den Enderdrachen besiegt haben.
- **Skill-Bibliothek:** Funktionierender Code wird mit `save_skill` gespeichert und ist danach als `skills.name(args)` aufrufbar, auch nach Neustarts. Nutzung und Fehler werden mitgezählt, damit das LLM schlechte Skills verbessert.
- **Gedächtnis:** Notizen (`remember`) für Basis, Portal, Gefahren und Festung, ein Journal der letzten Aufträge und die Tode mit Ort und Ursache. Nach einem Tod wird das LLM auf die liegengebliebenen Items hingewiesen.
- **Steuerung:** `!pause` / `!weiter` im Chat oder den Pause-Knopf im Dashboard. Ein eigener Auftrag unterbricht die Kampagne. Danach macht sie weiter.

**Realistische Erwartungen:** Die Diamantspitzhacke ist ein ehrgeiziges, aber erreichbares Ziel. Der Weg bis zum Drachen ist ein Langzeitexperiment mit vielen Stunden Laufzeit, vielen Toden und erheblichen API-Kosten. Ein lokales Modell schafft die frühen Etappen; für den Nether und das End braucht es ein starkes Modell (z. B. `claude-sonnet-5-5`).

Neu anfangen: das Volume bzw. den Ordner `data/` löschen. Nur die Skills behalten: `data/state.json` löschen.

### Sicherheit

Das LLM führt selbst geschriebenen Code aus. `node:vm` ist **keine** Sicherheitsgrenze, der Code hat im Zweifel die Rechte des Node-Prozesses. Deshalb ist der Agent-Container abgeschottet: Dateisystem nur lesbar (außer `/data`), keine Linux-Capabilities, Speicher- und Prozesslimit. Starte den Bot mit `CODE_ENABLED=true` nicht direkt auf deinem Rechner, sondern nur im Container. Mit `CODE_ENABLED=false` gibt es nur die festen Werkzeuge.

## Frei spielen

`MODE=autonomous`: Wenn kein Auftrag läuft, setzt sich der Bot selbst ein nächstes Teilziel, ohne festen Plan.

## Werkzeuge des LLM

| Tool | Funktion |
|---|---|
| `look_around` | Position, Biom, Tageszeit, HP/Hunger, Inventar, Blöcke & Entities in der Nähe |
| `go_to`, `go_to_entity`, `follow_player`, `explore` | Bewegung per Pathfinding |
| `collect_block` | Blöcke abbauen und Drops einsammeln (`log` = jedes Holz) |
| `craft` | Craften, nutzt eine Werkbank in der Nähe. Meldet fehlende Zutaten. |
| `smelt` | Im Ofen schmelzen/braten, platziert bei Bedarf einen Ofen und wählt den Brennstoff |
| `place_block`, `equip`, `attack`, `eat` | Platzieren, ausrüsten, kämpfen, essen |
| `run_code` | Eigenes Mineflayer-JavaScript ausführen (Zeitlimit, Abbruch) |
| `save_skill` | Erprobten Code als wiederverwendbare Fähigkeit speichern |
| `remember` | Dauerhafte Notiz (Orte, Gefahren, Pläne) |
| `chat`, `stop`, `done` | Kommunikation und Ablaufsteuerung |

Die Wahrnehmung meldet zusätzlich Dimension, Rüstung, Feinde in der Nähe und die nächsten wichtigen Blöcke (Erze, Lava, Wasser, Portale, Festungsrahmen …).

Neue feste Fähigkeiten in `src/tools.js` ergänzen: `name`, `description`, JSON-Schema und `run(bot, args, ctx)`. Das LLM sieht sie automatisch.

Reflex ohne LLM: Bei Hunger < 14 isst der Bot automatisch, solange kein Auftrag läuft.

## Modellwahl

Wichtig ist zuverlässiges Tool-Calling. Empfehlungen (nicht gegen einen echten Server gebenchmarkt):

- **lokal:** `qwen2.5:14b` (guter Kompromiss), `qwen2.5:7b` / `llama3.1:8b` (schneller, macht mehr Fehler)
- **API:** jedes OpenAI-kompatible Endpoint (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`)

Kleine Modelle verlieren bei langen Ketten den Faden. Gib ihnen dann kleinere Aufträge oder setz `MAX_STEPS` niedriger.

## Tests

```bash
npm test
```

Die Tests prüfen die Agent-Schleife, Code-Ausführung (Zeitlimit, Abbruch, Fehlerzeilen), Skills, Meilenstein-Erkennung, Persistenz, Kontextkürzung, Token-Budget, die Übersetzung ins Anthropic-Format (mit gemocktem API-Aufruf) und das Dashboard. Ein Minecraft-Server ist dafür nicht nötig.

## Projektstruktur

```
src/index.js       Bot-Start, Chat-Steuerung, Autopilot, Reconnect
src/agent.js       Beobachten → LLM → Tools → Ergebnis-Schleife
src/tools.js       Fähigkeiten (Mineflayer-Aktionen)
src/perception.js  Spielzustand → Text
src/campaign.js    Etappenplan mit Meilenstein-Erkennung und Strategie-Hinweisen
src/coderunner.js  Ausführung von LLM-Code (vm, Zeitlimit, Abbruch, Skills)
src/store.js       Skill-Bibliothek und Spielstand auf der Platte
scripts/patch-viewer.cjs  Kamera-Verfolgung für die 3D-Ansicht (läuft nach npm install)
src/llm.js         LLM-Clients: OpenAI-kompatibel (Ollama …) und Anthropic
src/dashboard.js   Web-Dashboard (HTTP + Server-Sent Events)
public/index.html  Dashboard-Oberfläche
```

## Ausbauideen

- **Vision:** Bilder aus `prismarine-viewer` (headless) an Claude geben, damit er Bauwerke beurteilen kann.
- **Persistentes Gedächtnis:** Journal, Basis-Koordinaten und Kisteninhalt in SQLite/PostgreSQL speichern.
- **Mehrere Bots**, die sich Etappen teilen (z. B. einer sammelt Lohenruten, einer Enderperlen) und über Chat und gemeinsame Notizen abstimmen.
- **Vorgefertigte Start-Skills**, damit das LLM nicht alles von Null schreiben muss.
