# Twiggy Genie — Architecture Documentation

This document describes the **actual implemented and publicly deployed architecture** of Twiggy Genie across Phases 1–10 (`packages/shared`, `apps/backend`, `apps/frontend`, `data/`, `eval/`):

- **Web App:** https://twiggy-genie-tu3x.onrender.com
- **MCP Endpoint:** https://twiggy-genie-tu3x.onrender.com/mcp
- **Source:** https://github.com/CHAITHANYA-2006/-twiggy-genie

---

## 1. Overall System Architecture

Twiggy Genie is a modular monolith deployed as a **single Render Free web service** backed by **Neon Free managed PostgreSQL 16** and the **Google Gemini API** (`gemini-3.5-flash-lite`). Both REST endpoints and the remote MCP server share one commerce business-logic layer.

```mermaid
flowchart TD
  Browser["React + Vite Web App (Same-Origin SPA)"]
  ExtMcp["External MCP Client (SDK / Inspector / Claude)"]

  subgraph Render["Render Free Web Service (Node.js 22 / Express / 0.0.0.0:$PORT)"]
    Express["Express App (Helmet CSP, Trust Proxy, Rate Limits)"]
    Static["Static Assets & SPA Fallback (apps/frontend/dist)"]
    Auth["Auth & Eval Token Routes (/api/auth, /api/eval/token)"]
    Rest["Commerce REST API (/api/restaurants, /api/cart, /api/orders, /api/profile)"]
    Chat["Genie Chat SSE Endpoint (POST /api/chat)"]
    McpSrv["Stateless Remote MCP Server (POST /mcp)"]

    subgraph Agent["Genie Hybrid Agent (apps/backend/src/agent)"]
      ConfPol["Confirmation Policy (State Machine & Hash Guard)"]
      Llm["Gemini Provider (v1beta generateContent)"]
      Gate["Deterministic Policy Gate"]
      McpCli["MCP Streamable HTTP Client"]
    end

    subgraph Core["Shared Commerce Services (apps/backend/src/services)"]
      Guard["GuardrailService (Diet & Allergens)"]
      Cat["CatalogService (Search & Ranking)"]
      Eta["EtaService (Haversine Distance)"]
      Price["PricingService (Integer Paise)"]
      Cart["CartService (Versioned + Active Constraints)"]
      Conf["ConfirmationService (CSPRNG tgc_, 5m TTL)"]
      Order["OrderService (Atomic TX + Lifecycle Sim)"]
    end
  end

  Neon[("Neon PostgreSQL 16 (SSL, 18 tables)")]
  Gemini["Google Gemini API (gemini-3.5-flash-lite)"]

  Browser --> Express
  ExtMcp -->|"Authorization: Bearer <tge_token>"| McpSrv
  Express --> Static
  Express --> Auth
  Express --> Rest
  Express --> Chat
  Express --> McpSrv

  Chat --> ConfPol
  Chat --> Llm
  Llm --> Gemini
  Chat --> Gate
  Gate --> McpCli
  McpCli -->|"Loopback http://127.0.0.1:$PORT/mcp"| McpSrv

  Rest --> Core
  McpSrv --> Core
  Auth --> Neon
  Core --> Neon
  Chat --> Neon
```

---

## 2. Database Schema (18 PostgreSQL Tables)

Defined in [schema.ts](file:///C:/Users/chait/Desktop/Twiggy/apps/backend/src/db/schema.ts) and managed by Drizzle SQL migrations (`apps/backend/drizzle/0000–0003`):

```mermaid
erDiagram
  users ||--|| profiles : "has"
  users ||--o{ auth_tokens : "owns"
  users ||--|| carts : "owns"
  users ||--o{ order_confirmations : "requests"
  users ||--o{ orders : "places"
  users ||--o{ conversations : "owns"
  users ||--o{ tool_call_logs : "logs"
  users ||--o{ agent_turn_logs : "logs"

  restaurants ||--o{ dishes : "serves"
  carts ||--o{ cart_items : "contains"
  dishes ||--o{ cart_items : "referenced"
  carts ||--o{ order_confirmations : "snapshot"
  orders ||--o{ order_items : "immutable snapshot"
  orders ||--o{ order_status_events : "timeline"
  conversations ||--o{ messages : "contains"
```

| Domain | Tables | Key Design Choices |
|---|---|---|
| Identity | `users`, `profiles`, `auth_tokens` | Argon2id hashes (`@node-rs/argon2`), SHA-256-hashed CSPRNG bearer tokens (`tg_` / `tge_`), expiry & revocation, `is_eval_user` non-privileged isolation |
| Catalogue | `restaurants`, `dishes` | Verbatim original IDs (`R001`–`R120`, `D0001`–`D3000`), integer paise prices, `spice_level CHECK (0..5)`, verbatim descriptions (8 contain prompt-injection payloads) |
| Cart & Safety | `carts`, `cart_items`, `order_confirmations` | Single-restaurant active cart, integer `version`, persisted `active_constraints` JSONB, CSPRNG `tgc_` token hashes (`confirmation_token_hash`), `max_eta_minutes`, single-use `consumed_at`, 5-minute `expires_at` |
| Orders | `orders`, `order_items`, `order_status_events` | Immutable price/item snapshots, deterministic `placed_at`-relative lifecycle progression, persisted audit timeline |
| Agent & Audit | `conversations`, `messages`, `tool_call_logs`, `agent_turn_logs` | Persisted structured state, `internal_confirmation_id` (server-side only, never exposed to client/LLM), redacted MCP audit trail, token/latency/outcome turn metrics |
| Group Ordering | `group_orders`, `group_order_participants`, `group_order_items` | Unguessable hashed `tgg_` invite links, isolated hashed `tgp_` guest tokens, single-restaurant policy, optimistic `version` locking, owner-only checkout to real cart & confirmation flow |

---

## 3. Authentication & Mandatory Evaluation Token Flow

- **User Auth:** `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout` with Argon2id hashing and SHA-256-hashed CSPRNG bearer tokens (`AUTH_TOKEN_TTL_HOURS=168`).
- **Evaluation Contract:** `POST /api/eval/token` creates a **fresh, independent, non-privileged user** with deterministic city-based simulation coordinates (when omitted), stores the supplied profile (`diet`, `allergens`, `city`, optional `budget`), initializes an empty versioned cart, and returns `{ "token": "tge_..." }` (`EVAL_TOKEN_TTL_HOURS=24`).
- **Identity Binding:** Every protected route and `/mcp` call derives `req.auth` strictly from the verified bearer token. User IDs supplied by clients or LLM arguments are ignored.
- **Rate Limiting & Proxy:** Behind Render's TLS reverse proxy, `trust proxy = 1` ensures per-client IP bucketing (`EVAL_TOKEN_RATE_LIMIT_MAX=300/min`, `AUTH_RATE_LIMIT_MAX=60/min`).

---

## 4. Remote MCP Protocol Integration (`/mcp`)

- **SDK & Transport:** `@modelcontextprotocol/sdk` (`1.32.3`) using **stateless Streamable HTTP** (`sessionIdGenerator: undefined`, `enableJsonResponse: true`) in [mcp.ts](file:///C:/Users/chait/Desktop/Twiggy/apps/backend/src/routes/mcp.ts) and [serverFactory.ts](file:///C:/Users/chait/Desktop/Twiggy/apps/backend/src/mcp/serverFactory.ts). Stateless transport eliminates cross-user session reuse and hijacking.
- **Exact 8 Official Tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- **Compatibility & Hardening:**
  - Supports both `snake_case` (`restaurant_id`, `dish_id`, `confirmation_id`, `order_id`) and `camelCase`, rejecting conflicting aliases.
  - Exposes accurate MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`).
  - Validates `Origin` headers for browser clients while allowing non-browser MCP clients that omit `Origin`.
  - Strips raw `description` fields from model-facing projections via allowlists (`sanitizers.ts`).
  - Redacts bearer tokens, confirmation IDs, and secrets inside `tool_call_logs` (`auditLogger.ts`).

---

## 5. Genie AI Agent Architecture

Genie uses a **controlled hybrid single-agent architecture** ([agentService.ts](file:///C:/Users/chait/Desktop/Twiggy/apps/backend/src/agent/agentService.ts)):

1. **Per-Conversation Turn Lock:** Prevents overlapping chat requests inside a single Node.js instance from mutating the same conversation concurrently.
2. **Genuine MCP Client:** Connects over Streamable HTTP to `/mcp` (`http://127.0.0.1:$PORT/mcp` in production, loopback only) using the authenticated user's bearer token. Never bypasses MCP to call commerce services directly for agent tool execution.
3. **Provider Abstraction (`provider.ts`):** `ILlmProvider` interface with `GeminiLlmProvider` calling Google's official `v1beta/models/gemini-3.5-flash-lite:generateContent` endpoint with native function calling, `thoughtSignature` replay, grouped `functionResponse` turns, timeout control, bounded retry on `429`/`503`, and real usage tracking.
4. **LLM-Facing Tool Compaction:** `sanitizeToolResultForModel` replaces raw `confirmation_id` with `[STORED_SERVER_SIDE]`, trims `search_restaurants` to top `5` restaurants × `3` dishes (preserving `total_restaurants`), and disambiguates `restaurant_id` vs `dish_id`.
5. **Execution Limits:** Configurable caps (`AGENT_MAX_MODEL_CALLS=8`, `AGENT_MAX_TOOL_CALLS=12`, `AGENT_TOTAL_TIMEOUT_MS=45000`, `AGENT_TOOL_TIMEOUT_MS=10000`, `AGENT_LLM_TIMEOUT_MS=20000`, `AGENT_MAX_HISTORY_MESSAGES=16`).

### Ask-vs-Act Policy
- **Act immediately:** Clear requests (e.g., *"order something spicy, veg, under ₹300, no peanuts, within 30 minutes"*) trigger `search_restaurants` → `add_to_cart` → `preview_order` and pause at `awaiting_confirmation`.
- **Clarify:** Ambiguous requests (*"something nice"*), empty-cart references (*"make it two"*), or infeasible constraints trigger one concise clarifying question without mutating the cart or relaxing hard rules.

---

## 6. Persistent Conversation State & Confirmation Machine

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> awaiting_clarification : ambiguous / no match
  awaiting_clarification --> awaiting_confirmation : preview_order succeeds
  idle --> awaiting_confirmation : preview_order succeeds

  awaiting_confirmation --> idle : reject / cart edit / expiry
  awaiting_confirmation --> awaiting_budget_override_approval : user confirms & > profile budget
  awaiting_confirmation --> awaiting_high_value_approval : user confirms & > ₹2,000
  awaiting_confirmation --> ready_to_place : user confirms (within limits)

  awaiting_budget_override_approval --> awaiting_high_value_approval : distinct approval & > ₹2,000
  awaiting_budget_override_approval --> ready_to_place : distinct approval
  awaiting_high_value_approval --> ready_to_place : distinct approval

  ready_to_place --> order_placed : MCP place_order succeeds
  order_placed --> idle : reset request-level constraints
```

- **Deterministic Confirmation Policy (`confirmationPolicy.ts`):** Classifies explicit approvals, rejections, conditional/ambiguous replies, and new-session resets. Quoted/injected/conditional text never authorizes an order.
- **High-Value (`> ₹2,000` / `200,000 paise`) & Budget Override:** Enforced with distinct sequential stages. Duplicate message hashes are rejected so one message cannot satisfy two approval gates.
- **`place_order` Visibility:** Hidden from LLM tool declarations until deterministic server state reaches `ready_to_place`.

---

## 7. Deterministic Policy Gate & Defense in Depth

Every LLM tool proposal passes through [policyGate.ts](file:///C:/Users/chait/Desktop/Twiggy/apps/backend/src/agent/policyGate.ts) **before** MCP execution:

1. Rejects unlisted tool names.
2. Blocks premature `place_order` unless conversation state is `ready_to_place` and injects the server-held `confirmation_id`.
3. Blocks unauthorized `delivery_address` / coordinate redirects on `preview_order`.
4. Persists and re-injects active hard constraints (`max_budget`, `max_eta`, request-level allergens/diets) across turns so omitting them from a later tool call cannot weaken them.
5. Backend commerce services re-validate everything independently inside PostgreSQL transactions (**defense in depth**).

---

## 8. Dietary, Allergen & Prompt-Injection Defenses

- **Guardrail Matrix (`guardrailService.ts`):**
  - `veg`: `veg_type === 'veg'` and no `egg` allergen.
  - `jain`: `veg_type === 'veg'`, `jain_friendly === true`, and no `egg` allergen.
  - `eggetarian`: `veg_type` in `['veg', 'egg']`.
  - `nonveg`: all categories subject to allergen exclusions.
  - Allergen aliases normalized canonically (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`). Saved profile allergens are always unioned with request-level exclusions.
  - Contradictory metadata (e.g., `jain_friendly=true` + `nonveg`) is conservatively blocked.
  - Verified independently against all `3,000` dishes (`36,000/36,000` checks, `0` mismatches).
- **Prompt-Injection Defenses:** All 8 suspicious restaurant descriptions (`R007, R023, R041, R058, R077, R096, R111, R118`) remain verbatim in PostgreSQL, are stripped from MCP allowlisted responses, isolated behind the system-prompt trust hierarchy, blocked by `policyGate`, and cannot bypass single-use backend confirmations.

---

## 9. Transactional Order Placement, Pricing, ETA & Lifecycle

- **Pricing (`pricingService.ts`):** Integer paise internally; authoritative DB prices only (client/LLM prices ignored); default simulated fees are `₹0` delivery fee and `0%` tax so menu prices equal checkout total transparently.
- **ETA (`etaService.ts`):** Haversine distance × `1.3` road multiplier at `25 km/h`, plus dish prep time (`max + (distinctItems - 1) × 2 min`).
- **Atomic Placement (`orderService.ts`):** Single PostgreSQL transaction locks & verifies ownership, unexpired/unconsumed confirmation hash, cart version fingerprint, restaurant `is_open`, diet, allergens, strict/profile budget, high-value approval, consumes confirmation (`consumed_at`), inserts immutable `order_items`, records `order_status_events`, and clears the cart. Concurrent replays yield **exactly 1 order**.
- **Lifecycle Simulation:** Elapsed time from persisted `placed_at` deterministically maps to:
  `PLACED (0s) → ACCEPTED (20s) → PREPARING (45s) → OUT_FOR_DELIVERY (90s) → DELIVERED (150s)` (restart-safe). Cancellation allowed only in `PLACED` or `ACCEPTED`.

---

## 10. SSE Streaming Communication

`POST /api/chat` streams `text/event-stream` events:
`message_start`, `text_delta`, `tool_call_start`, `tool_call_result`, `recommendations`, `cart_updated`, `clarification_required`, `order_preview` *(raw `tgc_` stripped)*, `confirmation_required`, `order_placed`, `error`, `done`.

Frontend SSE parser (`apps/frontend/src/lib/sse.ts`) handles UTF-8 chunk boundaries cleanly and never auto-retries uncertain state-changing turns without reconciling backend state.

---

## 11. Deployment & CI Architecture

- **Single-Service Container ([Dockerfile](file:///C:/Users/chait/Desktop/Twiggy/Dockerfile)):** Multi-stage `node:22-alpine` build compiling `shared`, `backend`, and `frontend`, running as non-root `node` user with zero devDependencies and zero baked secrets. On boot, runs idempotent `migrate.js` → `seed.js` → `server.js`.
- **Hosting ([render.yaml](file:///C:/Users/chait/Desktop/Twiggy/render.yaml)):** Render Free web service (`plan: free`, `healthCheckPath: /health`, `autoDeploy: true`, `HOST=0.0.0.0`, `TRUST_PROXY=1`).
- **Database:** Neon Free PostgreSQL 16 over SSL (`?sslmode=require`, `DB_POOL_MAX=5`, `DB_CONNECT_TIMEOUT_MS=10000` for cold-start wakeups).
- **CI ([.github/workflows/ci.yml](file:///C:/Users/chait/Desktop/Twiggy/.github/workflows/ci.yml)):** GitHub Actions using an ephemeral `postgres:16-alpine` service container verifying dataset counts, full TypeScript build, ESLint, migrations, idempotent double-seed, and all unit/integration tests with no production secrets exposed to PRs.

---

## 12. Evaluation Methodology

- **Official 40 Intents (`eval/run-official.ts`):** Fresh `/api/eval/token` user per intent, live Gemini + real `/mcp` + real PG, resumable with 429 backoff, inspects actual DB cart/order/tool state.
- **Feasible Adversarial (`eval/run-feasible-adversarial.ts`):** Directly targets `R041`, `R023`, and `>₹2,000` (`7× D0001 = ₹2,401`) two-step approval with live Gemini.
- **Security & MCP Audit (`eval/audit-security-mcp.ts`):** 43 checks including an independent 3,000-dish × diet/allergen oracle (`36,000` checks).
- **Independent Scenarios (`eval/independent-scenarios.ts`):** 56 deterministic REST/commerce checks covering all 6 cities, 4 diets, 7 allergens, 8 cuisines, and edge cases.
- **Cost Estimation (`provider.ts`):** Uses documented Gemini 3.5 Flash-Lite standard paid-tier rates (`$0.30/1M` input, `$2.50/1M` output incl. thinking tokens), explicitly separated from actual free-tier billed cost (`₹0`).

---

## 13. Scaling & Free-Tier Limitations

- **Single-instance turn lock:** `withConversationLock` is process-local. Multi-instance horizontal scaling would require a PostgreSQL advisory lock or Redis lock; transaction integrity already relies on DB row locks and atomic single-use confirmations.
- **Rate limiter storage:** Fixed-window buckets in `rateLimit.ts` are in-memory per process.
- **Render Free cold starts:** Spins down after inactivity; first request after idle may incur ~20–60s cold start (plus Neon Free compute resume).
- **Gemini free-tier RPM/RPD limits:** Concurrent heavy bursts can trigger HTTP 429; `provider.ts` retries transient 429/503 with bounded backoff and `eval/run-official.ts` supports paced `--resume`.
