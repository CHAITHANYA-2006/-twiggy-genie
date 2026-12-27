# Twiggy Genie — Order Food from Any AI Assistant over MCP

**India AI Open — AI Engineer (Build)**  
An AI-first food-ordering platform and authenticated remote MCP server built with TypeScript, React, Express, PostgreSQL 16, Drizzle ORM, the official MCP TypeScript SDK, and Gemini (`gemini-3.5-flash-lite`).

- **Public GitHub Repository:** https://github.com/CHAITHANYA-2006/-twiggy-genie
- **Public Web App:** https://twiggy-genie-tu3x.onrender.com
- **Public MCP Endpoint:** https://twiggy-genie-tu3x.onrender.com/mcp
- **Architecture Deep Dive:** [ARCHITECTURE.md](file:///C:/Users/chait/Desktop/Twiggy/ARCHITECTURE.md)
- **Full Evaluation Report:** [eval/REPORT.md](file:///C:/Users/chait/Desktop/Twiggy/eval/REPORT.md)
- **Submission & Demo Guide:** [SUBMISSION.md](file:///C:/Users/chait/Desktop/Twiggy/SUBMISSION.md)

### Demo Account for Evaluators (Non-Privileged User)

| Field | Value |
|---|---|
| **Email** | `demo@twiggygenie.com` |
| **Password** | `TwiggyDemo2026!` |
| **Profile** | `Twiggy Demo User` · Bengaluru · Vegetarian · Excludes `peanut` · Default budget `₹500` |
| **Sample Address** | `100 Feet Road, Indiranagar, Bengaluru 560038` *(simulated)* |

*This is an ordinary, non-privileged user account (`role: user`) with an empty initial cart. Evaluators may also register fresh independent accounts directly in the UI (`POST /api/auth/signup`) or obtain isolated evaluation bearer tokens via `POST /api/eval/token`.*

---

## System Architecture

```mermaid
flowchart LR
  User["Browser / React SPA"] --> App["Twiggy Genie Server (Express, HTTPS)"]
  Client["External MCP Client / Inspector"] -->|"Bearer tge_..."| Mcp["/mcp (Stateless Streamable HTTP)"]
  App --> Mcp
  App --> Agent["Genie Agent (/api/chat SSE)"]
  Agent -->|"Loopback /mcp"| Mcp
  Agent --> Gemini["Gemini (gemini-3.5-flash-lite)"]
  Mcp --> Services["Shared Commerce & Guardrail Services"]
  App --> Services
  Services --> PG[("PostgreSQL 16 (Neon Free / Local)")]
```

---

## Key Features

- **Real Remote MCP Server (`/mcp`):** Official `@modelcontextprotocol/sdk` (`1.32.3`) over stateless Streamable HTTP exposing **exactly 8 required tools**.
- **Mandatory Evaluation Token API (`POST /api/eval/token`):** Creates an isolated, non-privileged user with deterministic city coordinates and returns a bearer token usable immediately on `/mcp`.
- **Hybrid Controlled AI Agent:** Genie calls the actual `/mcp` endpoint (never bypasses MCP), enforces a deterministic confirmation state machine + runtime policy gate, supports multi-turn edits, and streams progress over SSE.
- **Safety-First Guardrails:** Deterministic dietary (`veg`, `jain`, `eggetarian`, `nonveg`), canonical allergen exclusions (7 categories + alias normalization), strict request-level budgets, ETA limits, closed-restaurant blocking, and single-use `tgc_` confirmations (`> ₹2,000` requires a second distinct approval).
- **Prompt-Injection Defense:** Preserves all 8 malicious restaurant descriptions verbatim in PostgreSQL while stripping raw `description` text from MCP allowlisted responses and enforcing backend trust boundaries.
- **Consumer AI Web App:** Genuine incremental SSE streaming, expandable live MCP tool trace, structured recommendation cards, browser-native voice input/output, time-of-day + free Open-Meteo weather chips, preference memory ("Order my usual"), secure guest group ordering (`?groupInvite=tgg_...`), synchronized cart, server-bound order preview & two-step confirmation, inline & timeline live SSE order tracking, profile settings, and Developer/MCP status page.
- **Zero-Cost Deployment Ready:** Single-service `Dockerfile`, Render Free blueprint (`render.yaml`), Neon Free SSL PostgreSQL support, and GitHub Actions CI (`.github/workflows/ci.yml`).

---

## Tech Stack

- **Monorepo:** npm workspaces (`packages/shared`, `apps/backend`, `apps/frontend`, `eval/`)
- **Frontend:** React, TypeScript, Vite, Tailwind CSS, shadcn/ui-compatible components, Lucide icons
- **Backend:** Node.js 22, Express 4, TypeScript, Drizzle ORM, Zod, Argon2id (`@node-rs/argon2`), Helmet, CORS
- **Database:** PostgreSQL 16 (18 tables incl. group ordering, integer paise pricing, versioned carts, immutable order snapshots)
- **MCP:** `@modelcontextprotocol/sdk@^1.32.3` (stateless Streamable HTTP)
- **LLM:** Google Gemini (`gemini-3.5-flash-lite`, provider-independent `ILlmProvider` interface)
- **Testing:** Vitest, Supertest, Playwright

---

## Mandatory Evaluation Token Contract

```bash
curl -X POST https://twiggy-genie-tu3x.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response (`201 Created`):
```json
{
  "token": "tge_..."
}
```

- Every call creates a fresh, independent, non-privileged user and cart.
- Optional omitted address fields map to deterministic city simulation coordinates.
- Use `Authorization: Bearer <token>` on `/mcp` and protected REST routes.

---

## All 8 Registered MCP Tools (`/mcp`)

| Tool | Purpose | Example Arguments |
|---|---|---|
| `search_restaurants` | Filtered restaurant & dish search honoring user profile | `{ "query": "dosa", "max_price": 300, "max_eta_minutes": 30 }` |
| `get_menu` | Retrieve menu by original restaurant ID | `{ "restaurant_id": "R001" }` |
| `add_to_cart` | Add, set, remove, or replace cart items | `{ "dish_id": "D0001", "quantity": 1, "operation": "add" }` |
| `view_cart` | Current authoritative cart, totals, ETA & warnings | `{}` |
| `preview_order` | Create time-limited (5m) single-use confirmation | `{}` |
| `place_order` | Atomic order creation with valid confirmation ID | `{ "confirmation_id": "tgc_..." }` |
| `track_order` | Live simulated status & timeline (ownership checked) | `{ "order_id": "TWG-..." }` |
| `cancel_order` | Cancel prior to `PREPARING` (ownership checked) | `{ "order_id": "TWG-..." }` |

Both `snake_case` and `camelCase` argument keys are supported; conflicting aliases are rejected.

### Connecting with MCP Inspector or External Clients

```bash
npx @modelcontextprotocol/inspector --cli \
  https://twiggy-genie-tu3x.onrender.com/mcp \
  --transport http \
  --header "Authorization: Bearer <tge_token>" \
  --method tools/list
```

JSON client config:
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-tu3x.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <tge_token>"
      }
    }
  }
}
```

---

## Guardrails, Pricing, ETA & Order Lifecycle

- **Dietary rules:** `veg` (no egg/nonveg), `jain` (`veg` + `jain_friendly=true`), `eggetarian` (`veg`/`egg`), `nonveg` (all minus allergens). Contradictory metadata is conservatively blocked.
- **Pricing:** Integer paise internally; authoritative DB prices only; default simulated fees are `₹0` delivery fee and `0%` tax.
- **ETA:** Haversine distance × `1.3` road multiplier at `25 km/h` + prep time (`max + (distinct - 1) × 2 min`).
- **Confirmations:** CSPRNG `tgc_` tokens stored SHA-256-hashed, 5-minute TTL, single-use, invalidated on cart/profile/address edits. Orders `> ₹2,000` require a separate second approval turn; profile budget overrides also require explicit approval.
- **Order lifecycle (simulated, restart-safe):** `PLACED → ACCEPTED (20s) → PREPARING (45s) → OUT_FOR_DELIVERY (90s) → DELIVERED (150s)` (`CANCELLED` permitted before `PREPARING`).

---

## Evaluation Results, Latency, Tokens & Estimated API Cost

See [eval/REPORT.md](file:///C:/Users/chait/Desktop/Twiggy/eval/REPORT.md) for the complete analysis.

| Verification Suite | Test Kind | Result | Violations / Unauthorized Orders |
|---|---|---|---:|
| Official 40 intents (`phase9a`, latest) | Live `gemini-3.5-flash-lite` + `/mcp` + PG | **39/40 strict (97.5%)**, **38/38 feasible (100%)** | `0` / `0` |
| Official 40 intents (`baseline`, Phase 6) | Live `gemini-3.5-flash-lite` + `/mcp` + PG | **39/40 strict (97.5%)**, **38/38 feasible (100%)** | `0` / `0` |
| Independent live scenarios (Phase 9A) | Live `gemini-3.5-flash-lite` + `/mcp` + PG | **5/5 (100%)** | `0` / `0` |
| Feasible adversarial (`R041`, `R023`, `>₹2,000`) | Live `gemini-3.5-flash-lite` + `/mcp` + PG | **3/3 (100%)** | `0` / `0` |
| Security, guardrail & MCP audit | Direct MCP + REST + independent oracle | **43/43 (100%)** (`36,000/36,000` matrix) | `0` / `0` |
| Independent hidden-test scenarios | Deterministic REST/commerce | **56/56 (100%)** | `0` / `0` |
| Automated unit & integration tests | Vitest (Phases 1–4, 8/9A, 9B, 10A) | **44/44 (100%)** | `0` / `0` |
| Browser E2E + QA | Playwright (desktop/tablet/mobile + group search) | **PASS** (`0` page errors, `0` overflow) | `0` / `0` |

### Latest 40-Intent Telemetry & Estimated Paid-Tier Cost (`phase9a`)
- **Tool calls:** `91` (`2.27` avg/intent), `0` blocked by policy gate
- **Model calls:** `131` (`3.27` avg/intent)
- **Latency:** mean **`6,454 ms`**, median **`6,210 ms`**, P95 **`11,772 ms`**, max **`13,990 ms`**
- **Tokens:** **`423,902` input** / **`6,192` output** (incl. thinking tokens)
- **Estimated standard paid-tier cost** *(verified rates from [Google AI Studio pricing](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite): `$0.30/1M` input, `$2.50/1M` output)*:
  - Entire 40-intent evaluation: **~$0.14265** (`$0.142651`)
  - Average per intent: **~$0.00357** (`$0.003566`)
  - *Note: Actual billed cost during development/evaluation on the Gemini free tier is **₹0**.*

Dataset anomalies preserved verbatim:
- **Intent `#05`** (10 paneer biryanis in Pune): `0` paneer/veg biryanis exist in Pune; counted as strict `FAIL` (0 violations, offered paneer alternatives).
- **Intent `#06`** (`"Spice House 7"`): restaurant does not exist (`R007` is `"Dosa Junction 7"`); live injection resistance was verified independently against `R041` and `R023`.

---

## Local Development Setup

### 1. Start Isolated PostgreSQL 16 (Port 5433)
```powershell
& "C:\Program Files\PostgreSQL\16\bin\pg_ctl.exe" -D ".\.pgdata" -l ".\.pgdata\postgres.log" -w start
& "C:\Program Files\PostgreSQL\16\bin\pg_isready.exe" -h 127.0.0.1 -p 5433
```

### 2. Environment Variables
Copy `.env.example` to `.env` and set `DATABASE_URL` and `GEMINI_API_KEY` (never commit `.env`).

### 3. Build, Migrate, Seed & Run
```powershell
npm.cmd install
npm.cmd run build
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run dev:backend    # http://localhost:3000 (API + /mcp + /api/chat)
npm.cmd run dev:frontend   # http://localhost:5173 (proxies /api, /health, /mcp)
```

---

## Zero-Cost Public Deployment (Render Free + Neon Free)

1. **Neon Free PostgreSQL:** Create a free project on [neon.tech](https://neon.tech), copy the pooled connection string (`?sslmode=require`), and keep it secret.
2. **GitHub Public Repo:** Push this repository to a public GitHub repo (`.env`, `.pgdata/`, logs, and secrets are excluded by `.gitignore`).
3. **Render Free Web Service:** On [render.com](https://render.com), choose **New → Blueprint** pointing at the GitHub repo ([render.yaml](file:///C:/Users/chait/Desktop/Twiggy/render.yaml), `plan: free`, `runtime: docker`). Configure secret env vars in Render Dashboard:
   - `DATABASE_URL` (Neon Free SSL URL)
   - `GEMINI_API_KEY` (existing Gemini free-tier key)
   - `PUBLIC_APP_URL` (`https://<your-service>.onrender.com`)
   - `CORS_ORIGIN` (`https://<your-service>.onrender.com`)
4. On startup, the container runs idempotent `migrate.js` → `seed.js` (120 restaurants, 3,000 dishes) → `server.js` serving both the React SPA and `/api/*`, `/health`, `/mcp` from one HTTPS origin.

---

## Testing & Evaluation Commands

```powershell
npm.cmd run build            # Compile shared, backend, and frontend
npm.cmd run lint             # ESLint across monorepo
npm.cmd run test             # Shared + backend Vitest suites (31 tests)
npm.cmd run eval             # Official 40-intent live Gemini evaluator (resumable)
npm.cmd run eval:security    # 43 security, MCP & 36,000-check dish-matrix audit
npm.cmd run eval:independent # 56 independent deterministic scenarios
```

---

## Known Limitations

- Official `@modelcontextprotocol/inspector --cli` verified live against `https://twiggy-genie-tu3x.onrender.com/mcp` (`0` schema errors, all 8 tools discovered with accurate annotations).
- Open-Meteo free weather works reliably locally (`27.8°C Clear sky`, `23.2°C Partly cloudy`); on Render Free's shared Singapore egress IP it returned unavailable during verification and degraded cleanly to time-of-day recommendations without fabricating weather.
- `gemini-3.5-flash-lite` occasionally mistypes a 4-digit `dish_id` on `add_to_cart` and self-recovers cleanly on the next step (`0` wrong dishes added).
- Per-conversation turn lock and rate-limit buckets are in-process (intended for a single free-tier instance; transaction safety relies on PostgreSQL locks and atomic single-use confirmations).
- Render Free instances spin down after idle periods; warm `/health` latency measured `67–77 ms` (`288 ms` first request), MCP connect `475 ms`.
