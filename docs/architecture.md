# Second Brain architecture

A single-owner second brain on Cloudflare. It keeps memories for people and AI agents, and it follows Tiago Forte's
Building a Second Brain method:

- **CODE.** Capture, Organize, Distill, Express.
- **PARA.** Projects, Areas, Resources, Archives.

## Goals

- **One memory for every agent.** Every MCP client reaches the same brain at `/mcp`. A client signs in with OAuth or
  with a personal access token. A web dashboard shows the same data.
- **Scopes for work.** A *workspace* is a hard boundary, such as Personal, Company A, or a freelance client. Every
  read and write passes through an `Access` value. That value lists the workspaces the caller may touch. When a job
  ends, archive its workspace. Its memories stay searchable on request, but nothing captures into it by default.
- **PARA.** Inside a workspace, a note belongs to the Inbox (no container) or to one *container*. A container has the
  kind `project`, `area`, or `resource`. Archive is a container status, not a fourth kind, so an archived project
  remains a project.
- **CODE pipeline.**
  - **Capture.** MCP, REST, or the dashboard writes the note synchronously.
  - **Organize.** Enrichment runs asynchronously. It classifies the note's kind, title, tags, and suggested
    container, extracts a due date, embeds the note, finds duplicates, and adds related links.
  - **Distill.** Progressive Summarization stores `highlights` (layers 2 and 3) and `summary` (layer 4) for long
    notes.
  - **Express.** "Ask" answers with RAG over the notes the caller may read. The answer can be saved as a new note.
    In the dashboard chat, Ask also keeps memory current. When the owner says an answer is stale, Claude proposes
    `update_note`, `deprecate_note`, or `capture_note` (with `supersedes`). Each write is a TanStack AI
    `needsApproval` tool: the chat shows a diff card and runs the domain function only after 승인. A 되돌리기 button
    then calls `undoNoteFn`, or `trashNoteFn` for a captured note. MCP `ask` stays read-only.
- **Weekly Review.** A cron job writes a review note for each active workspace. The review covers:
  - inbox items to process
  - overdue and upcoming tasks
  - projects that have gone quiet

- **Integrations.** Each connection writes into one workspace and, optionally, one container. Supported sources:
  - **Notion.** Mirrors pages using an internal integration token.
  - **Calendars.** Reads secret iCal URLs from Google, Outlook, or iCloud.
  - **Email over IMAP.** Logs in with an app password over `cloudflare:sockets`.
  - **Inbound email.** Cloudflare Email Routing delivers mail to the Worker's `email()` handler.

  Agents, shortcuts, and bookmarklets capture through the REST API. `integrations/` ships agent session hooks: they
  recall at session start and capture at session end.
- **Web Push.** The dashboard is a PWA. A cron job sends a VAPID web push when a note's `due_at` arrives.

## Runtime

One Worker serves everything. It is built with TanStack Start and `@cloudflare/vite-plugin`.

| Path | Handler |
| --- | --- |
| `/mcp` | MCP Streamable HTTP (`@modelcontextprotocol/server`). better-auth OAuth access tokens protect it; personal access tokens also work. |
| `/api/auth/*`, `/.well-known/oauth-*` | better-auth: owner sign-in with a password or a passkey, and the OAuth 2.1 provider of `@better-auth/mcp` with Dynamic Client Registration, PKCE, refresh tokens, and Client ID Metadata Documents. The `/consent` page chooses which workspaces a client may access and whether it is read-only. |
| `/api/v1/*` | REST for CLI tools, shortcuts, and bookmarklets. It takes a bearer personal access token. |
| everything else | TanStack Start: SSR dashboard and server functions. The better-auth session cookie authenticates them. |
| `scheduled` | Every 15 minutes: enrichment retries, integration sync, reminders. Daily: maintenance. Sunday: Weekly Review. |
| `email` | Inbound email capture, when `BRAIN_INBOUND_EMAIL` is set. |

Heavy dependencies are imported with `import()` only inside the handler that needs them:

- the MCP SDK
- better-auth and its OAuth provider
- the passkey plugin (WebAuthn), in a second better-auth instance that only `/api/auth/passkey/*` and the account page load
- the Anthropic adapter (`ai/llm.ts` loads it on first use)
- TanStack AI (`domain/ask.ts` with `ask-tools.ts`, `enrich.ts`, and `review.ts` import it; MCP tools, server functions, and
  routes load those three modules with `import()` inside the handler that calls them)

A dashboard page load therefore never parses MCP code, and an MCP `recall` never parses TanStack AI.
Client routes are code split automatically.

## Bindings

| Binding | Product | Purpose |
| --- | --- | --- |
| `DB` | D1 | All relational data, plus the FTS5 trigram index |
| `VECTORIZE` | Vectorize | 1024-dimension cosine vectors from `@cf/baai/bge-m3`, with a `workspace_id` metadata index |
| `AI` | Workers AI | Embeddings and reranking |
| `APP_ORIGIN`, `OWNER_EMAIL`, `INBOUND_EMAIL` | text | Public origin, the owner's sign-in email, the inbound capture address |
| secrets | | `OWNER_PASSWORD`, `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `ANTHROPIC_API_KEY`, `VAPID_PRIVATE_KEY` |

OAuth clients, grants, sessions, passkeys, and tokens live in D1 tables owned by better-auth (`server/db/auth-schema.ts`).

`OWNER_PASSWORD` sets the owner's password when the account is created, and again only when its value changes. An HMAC of the last applied value is kept in `settings`, so a password changed on the account page survives deploys, and rotating the secret is the recovery path (`docs/development.md`).

## Data model (D1, Drizzle)

```
workspaces(id, slug UNIQUE, name, kind: personal|work|client|other, status: active|archived, color, created_at)
containers(id, workspace_id → workspaces, kind: project|area|resource, name, description,
           outcome, deadline_at, status: active|archived, created_at, updated_at)
notes(id, workspace_id → workspaces, container_id → containers NULL = inbox,
      title, content, kind: note|idea|decision|preference|fact|task|reference|journal|review|output,
      status: canonical|draft|deprecated, tags JSON, source, client,
      summary, highlights JSON, due_at, done_at, pinned,
      enrich_state: pending|done|failed, enrich_attempts, vector_count,
      version, created_at, updated_at, deleted_at NULL = live)
notes_fts(title, content, summary)  — FTS5 trigram, external content = notes, kept by triggers
note_versions(id, note_id, version, title, content, tags, status, container_id, reason, actor, created_at)
links(source_id, target_id, type: relates_to|supersedes|duplicate_of|part_of|follows, provenance: explicit|inferred,
      weight, created_at) PK(source_id, target_id, type)
access_tokens(id, name, token_hash UNIQUE, workspace_ids JSON | NULL = all, default_workspace_id,
              created_at, last_used_at, revoked_at)
integrations(id, provider: notion|ical|imap, name, workspace_id, container_id, secret_enc (AES-GCM),
             config JSON, cursor JSON, status: active|error|paused, last_synced_at, last_error, created_at)
integration_items(integration_id, external_id, note_id, version) PK(integration_id, external_id)
push_subscriptions(id, endpoint UNIQUE, p256dh, auth, created_at, last_ok_at, fail_count)
events(id, note_id, workspace_id, actor, action, detail JSON, created_at) — feeds history and undo
```

## Core types

```ts
/** Who is calling and what they may touch. Parsed once at the boundary and trusted everywhere after. */
interface Access {
  readonly actor: string            // "owner", "mcp:<client>", "token:<name>"
  readonly channel: "web" | "mcp" | "api" | "system"
  readonly client: string           // label recorded on writes, such as "claude-code"
  readonly workspaces: ReadonlySet<string> | "all"
  readonly defaultWorkspaceId: string
  readonly canWrite: boolean        // false for read-only OAuth grants
}
```

Ids are plain strings with a type prefix (`ws_`, `n_`, `pj_`); they are not branded types.

Every domain function takes `(access: Access, input)`. Bindings and `waitUntil` come from
`cloudflare:workers`. MCP tools, REST routes, server functions, and cron jobs are thin adapters over the
same domain functions: they parse input, call the domain, and present the result through `server/views.ts`.
The checks the domain runs live in `domain/access.ts`: `assertCanRead`, `assertCanWrite`, `assertFullAccess`
(management needs every workspace and write access), and `assertOwnerSession` (token management).

Notes change through one function, `writeNote` in `domain/notes.ts`. In one D1 batch it bumps the
version, records the event, and snapshots the prior state. It derives the side effects: re-enrichment
when the text or workspace changes, a fresh summary when the content changes under an unchanged one, and
a new reminder when the due date moves. A caller can pass the version it last saw; a newer version is a
`conflict`.

## Recall

1. Embed the query.
2. Query Vectorize with a `workspace_id $in` filter.
3. Query FTS5 with bm25, in the same workspaces.
4. Fuse the two lists with RRF.
5. Load the rows and drop deleted or out-of-scope ones.
6. Boost by status and recency, then optionally rerank with `bge-reranker-base`.

If Vectorize fails, the keyword arm still answers.

## Source layout (apps/web/src)

| Path | Owns |
| --- | --- |
| `server.ts` | Worker entry: routes auth, MCP, REST, Start; `scheduled`; `email` |
| `server/db/` | Drizzle schema and client. Migrations live in `apps/web/migrations` |
| `server/domain/` | Business logic. Every exported function takes `Access` first. No HTTP, no MCP. |
| `server/views.ts` | JSON views of domain results, shared by MCP `structuredContent` and REST |
| `shared/` | Dependency-free code for server and client: enums, Seoul time |
| `server/ai/` | Workers AI embeddings and reranking; Anthropic models via TanStack AI |
| `server/lib/` | Crypto, ids, the session check for server routes |
| `server/fns/` | TanStack Start server functions. Each uses the `ownerOnly` middleware, then calls the domain layer |
| `server/auth/` | better-auth setup, owner account, MCP grants and consent, the `/mcp` guard |
| `server/mcp/`, `server/rest/` | MCP tools (with a parity test against server functions), REST API |
| `server/integrations/`, `server/push/`, `server/jobs/` | Notion, iCal, IMAP, inbound email; Web Push; cron |
| `routes/` | Dashboard. `_app.tsx` is the signed-in layout; `login.tsx` is public |
| `components/ui/` | shadcn/ui primitives |
