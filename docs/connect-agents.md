# Connect your agents

MCP clients reach the same memory at one URL, `https://<host>/mcp`. `<host>` is your deployment's hostname.

There are two ways to authenticate.

- **OAuth (preferred).** The agent registers itself (Dynamic Client Registration, or a Client ID Metadata Document) and
  opens your browser. You sign in with the owner email and password, then choose what it may use. The agent then stays
  connected: its access token lasts a day and its refresh token renews itself on every use, for up to 180 days idle.
- **Personal access token.** For agents that cannot open a browser, such as scripts, CI, and hooks. Create one in the
  dashboard. Send it as `Authorization: Bearer sb_…`.

## What you decide at connect time

The consent page shows the agent's name, where access will be sent (with a warning when that is an app on this
computer), and whether the name is verified. A self-registered agent's name is not verified; an agent that uses a
Client ID Metadata Document shows the domain that publishes it. Then it asks three things.

1. **Which workspaces it can use.** Tick workspaces, or choose "All workspaces, including ones I create later".
   A workspace the agent was not given does not exist for it. It cannot search it, read its notes, or write to it.
2. **A default workspace.** Memories it saves without naming a workspace land here.
3. **Read only, or read and write.** A read-only agent does not see the write tools at all.

Use this to keep work apart. Give your company's agent only the Company workspace. Give a freelance client's agent only
that client's workspace. A personal assistant can have Personal and nothing else.

Personal access tokens carry the same choices (workspaces and a default) but always read and write. A token has no
read-only mode.

## Claude Code

```sh
claude mcp add --transport http brain https://<host>/mcp
```

Run `/mcp` inside Claude Code, choose `brain`, and sign in. For a headless machine, use a token:

```sh
claude mcp add --transport http brain https://<host>/mcp --header "Authorization: Bearer $BRAIN_TOKEN"
```

Add `--scope user` to make it available in every project.

## Claude.ai and Claude Desktop

Settings, then Connectors, then Add custom connector. Enter `https://<host>/mcp` and sign in when asked.
Claude connects from Anthropic's servers, so the deployment must be reachable from the internet.

## ChatGPT

Settings, then Connectors, then Advanced, then turn on Developer mode. Add a custom connector with the URL
`https://<host>/mcp` and choose OAuth. Developer mode can call every tool. Standard connectors expect `search` and
`fetch` tools, which this server does not offer, so use Developer mode.

## Codex

Add this to `~/.codex/config.toml`. Codex reads the token from an environment variable.

```toml
[mcp_servers.brain]
url = "https://<host>/mcp"
bearer_token_env_var = "BRAIN_TOKEN"
```

## Cursor

Add this to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` for one project.

```json
{
  "mcpServers": {
    "brain": {
      "url": "https://<host>/mcp",
      "headers": { "Authorization": "Bearer ${env:BRAIN_TOKEN}" }
    }
  }
}
```

Cursor also supports OAuth for remote servers. Leave out `headers` to use it.

## opencode

Add this to `opencode.json`. Without `headers`, opencode runs the OAuth flow. Run `opencode mcp auth brain` to start it.

```json
{
  "mcp": {
    "brain": {
      "type": "remote",
      "url": "https://<host>/mcp",
      "headers": { "Authorization": "Bearer {env:BRAIN_TOKEN}" }
    }
  }
}
```

## pi

pi does not speak MCP on its own. Use the REST API below from a pi extension or a shell tool, or wire the session hook.
If you add an MCP adapter to pi, point it at `https://<host>/mcp` with the bearer header.

## Any other MCP client

The endpoint is Streamable HTTP and stateless. A client that supports remote MCP with OAuth discovers everything from the
`WWW-Authenticate` challenge on an unauthenticated request:

| Document | URL |
| --- | --- |
| Protected resource metadata (RFC 9728) | `https://<host>/.well-known/oauth-protected-resource/mcp` (also at the root path) |
| Authorization server metadata (RFC 8414) | `https://<host>/.well-known/oauth-authorization-server/api/auth` (also at the root path) |

The authorization server lives under `https://<host>/api/auth`: `oauth2/authorize`, `oauth2/token`, and
`oauth2/register` for open Dynamic Client Registration of public clients (PKCE required). Scopes are `memory:read`,
`memory:write`, and `offline_access` (needed for a refresh token). Clients that only accept a static header use a
token.

What an agent writes is labelled with its registered name, or with the token's name for a personal access token. The
label appears in each note's history.

## What the agent can do

| Tool | Use |
| --- | --- |
| `list_workspaces`, `list_containers`, `create_container` | See scopes and PARA containers; create a project, area, or resource |
| `remember` | Save a decision, preference, fact, or task |
| `recall` | Search by meaning and keywords |
| `get`, `list_recent`, `history`, `connections` | Read notes, the Inbox, versions, and links |
| `update`, `append`, `move`, `set_status`, `resolve` | Change a note |
| `forget`, `undo` | Trash a note; reverse the last change |
| `link`, `unlink` | Relate notes |
| `brief`, `weekly_review` | What needs attention; the latest weekly review |
| `run_dreams`, `list_proposals`, `resolve_proposal` | Look for cleanups now, then see and apply, dismiss, or revert the proposals |

The server's instructions tell agents to recall at the start of a session and before answering questions about your
past choices, and to remember only durable things.

## Personal access tokens

Create a token in the dashboard under Settings, Access tokens. Name it for what uses it, pick its workspaces and its
default workspace, and copy it. **It is shown once.** Revoke it there at any time. Use one token per tool, so a lost
token costs you one revoke.

## REST API

Every route needs `Authorization: Bearer …` with one of two tokens, and returns JSON.

- A personal access token (`sb_…`). Use it for scripts and shortcuts.
- An OAuth access token. An app signs in as an agent does (see "Any other MCP client") and asks for the resource
  `https://<host>/mcp`. The token then has the grant's workspaces and default workspace. It needs `memory:read`, and it
  changes notes only when both the grant and the token allow writing (`memory:write`). A revoked grant answers 401.

A successful answer has `"ok": true`. An error looks like
`{"ok": false, "error": {"code": "forbidden", "message": "…"}}`. `unavailable` (503) and `internal` (500) are worth a
retry. `conflict` (409) means the note changed first, so read it again before retrying. `unauthorized` (401) needs a new
token. Other errors fail the same way again.
`packages/brain-api` holds the request and response schemas.

| Route | Answer |
| --- | --- |
| `GET /api/v1/workspaces` | The workspaces the token reaches, the default one, and `canWrite` |
| `GET /api/v1/containers?workspace=` | Active projects, areas, and resources |
| `GET /api/v1/brief?workspace=` | Overdue and coming tasks, the Inbox, the latest weekly review |
| `GET /api/v1/notes?workspace=&container=&kind=&cursor=&limit=` | A page of notes, newest first. `container=inbox` lists unfiled notes. `limit` is 30 unless set, at most 100. Send `next` back as `cursor` |
| `GET /api/v1/notes/:id` | One note in full, with its links |
| `GET /api/v1/recall?q=&workspace=` | Notes found by meaning and keywords |
| `POST /api/v1/capture` | Saves a note |
| `POST /api/v1/capture/file` | Saves the text of a file |
| `POST /api/v1/notes/:id/resolve` | `{"action": "done"}` or `"reopen"` |
| `POST /api/v1/notes/:id/accept-suggestion` | Files an Inbox note where the classifier suggested |
| `POST /api/v1/notes/:id/move` | `{"container": "…" or null, "workspace": "…"}`. Null is the Inbox. Without `workspace` the note stays in its own |
| `POST /api/v1/notes/:id/trash`, `/restore` | Trashes a note or brings it back. Safe to repeat |

The routes under `/notes/:id/` answer with the changed note.

```sh
export BRAIN_URL=https://<host>
export BRAIN_TOKEN=sb_…

# Capture. Only "content" is required. "workspace" and "container" take a slug, name, or id.
curl -sS -X POST "$BRAIN_URL/api/v1/capture" \
  -H "Authorization: Bearer $BRAIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"content":"Renewal is due 2027-01-15","kind":"task","due":"2027-01-15","workspace":"personal","tags":["admin"]}'
# {"ok":true,"id":"n_…"}

# Recall
curl -sS "$BRAIN_URL/api/v1/recall?q=billing%20database&workspace=personal&limit=5" -H "Authorization: Bearer $BRAIN_TOKEN"

# A file. "meta" is optional JSON: name (the file's name), content (your own words), title, workspace, source, once.
curl -sS -X POST "$BRAIN_URL/api/v1/capture/file" -H "Authorization: Bearer $BRAIN_TOKEN" \
  -F 'meta={"content":"The signed lease","workspace":"personal"}' -F "file=@lease.pdf"

# What needs attention
curl -sS "$BRAIN_URL/api/v1/brief?workspace=personal" -H "Authorization: Bearer $BRAIN_TOKEN"

# One note, with its links
curl -sS "$BRAIN_URL/api/v1/notes/n_…" -H "Authorization: Bearer $BRAIN_TOKEN"

# Workspaces this token may use
curl -sS "$BRAIN_URL/api/v1/workspaces" -H "Authorization: Bearer $BRAIN_TOKEN"
```

`capture` accepts `content`, `title`, `workspace`, `container`, `kind`, `tags`, `due` (ISO 8601), `url`, `source`,
and `once`. A `source` that names the dashboard (`web`) or an integration (such as `m365`) is saved as `api`.

### Sending a capture again

A client that may lose the answer sends `"once": {"key": "<uuid>", "at": "<ISO 8601 time>"}` with a capture or a file.
`at` is when the user captured it and becomes the note's date. It needs seconds and either `Z` or an offset, and may not
be more than five minutes in the future. The first request with a key answers 201. Every later one answers 200 with the
same id and changes nothing, even when the note was edited or trashed since. It answers 403 when the note has moved to a
workspace the token cannot reach. After the trash purges that note, 30 days on, the key makes a new one.

### Files

The server reads a file's text and keeps the text, not the file. The note holds your words, the file name, and the text,
cut to 100,000 characters. A file may be at most 10,000,000 bytes. It reads plain text, PDF, Word (`.docx`), Excel,
OpenDocument text and spreadsheets, CSV, Numbers, HTML, XML, and JPEG, PNG, WebP, SVG, GIF, and BMP images. The type is
judged by the file name's extension, so send a name that has one, in `meta` when your HTTP client encodes the name on
the file part. Any other type, and a file the converter rejects, answers 415 `unsupported`. A converter that does not
answer, or is out of capacity for now, gives 503 `unavailable`. A protected (MIP) file is not decrypted on this route.

### iOS Shortcuts

Use the action "Get Contents of URL". Method POST, header `Authorization: Bearer sb_…`, request body JSON with
`content` set to the Shortcut input. Add it to the Share Sheet to save from any app.

### Bookmarklet

Create a bookmark and paste this into its URL field, after replacing the host and token. The readable version is
`integrations/bookmarklet.js`. Create a separate token for it, because the token lives inside the bookmark.

```
javascript:(()=>{const U="https://<host>",T="sb_replace_me",s=String(getSelection()).trim();fetch(U+"/api/v1/capture",{method:"POST",headers:{Authorization:"Bearer "+T,"Content-Type":"application/json"},body:JSON.stringify({title:document.title,content:s||document.title,url:location.href,kind:"reference",tags:["web"],source:"bookmarklet"})}).then(r=>r.json()).then(r=>alert(r.ok?"Saved to Second Brain":"Not saved: "+(r.error?.message??"unknown"))).catch(e=>alert("Not saved: "+e.message))})();
```

A page with a strict Content-Security-Policy can block the request.

## Email capture

When the deployment has an inbound address, mail sent to it becomes a note. Each workspace lists the senders whose mail
lands in it, under Settings > the workspace > 연동: exact addresses (`me@example.com`) or whole domains (`@example.com`),
plus the container the notes go to. A sender's mail goes to the workspace that lists it, and an exact address wins over a
domain, so `me@company.com` can go to Personal while the rest of `@company.com` goes to a work workspace. One entry
belongs to one workspace at a time. An archived workspace keeps its entries and refuses their mail until it is restored.
Mail from a sender no workspace lists is rejected.

The check uses the message's `From` address, and Cloudflare must have authenticated that address's domain: DMARC
passes for it, or SPF or DKIM passes for a domain aligned with it. Other mail is rejected with a permanent SMTP error.
This means a sender domain with no DMARC record, SPF, or DKIM cannot mail notes in, even when it is allowlisted.
Most mail providers sign with DKIM, so ordinary mail from them passes.

## Session hooks

`integrations/hooks/brain-hook.mjs` is a dependency-free Node script (Node 18 or newer).

- `start` recalls notes about the current project and prints them. Claude Code and Codex add a SessionStart hook's output
  to the model's context.
- `stop` captures a note about the session. It reads a plain-text summary on stdin, or the hook's JSON payload, in which
  case it uses `summary`, `last_assistant_message`, or the last assistant message in `transcript_path`. Text under 80
  characters is skipped.

It reads `BRAIN_URL` and `BRAIN_TOKEN` from the environment. Optional: `BRAIN_WORKSPACE`, `BRAIN_CLIENT`,
`BRAIN_MIN_CHARS`. It never fails the session. Errors go to stderr and the exit code is 0.

### Claude Code

In `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "BRAIN_CLIENT=claude-code node /path/to/second-brain/integrations/hooks/brain-hook.mjs start" }] }
    ],
    "SessionEnd": [
      { "hooks": [{ "type": "command", "command": "BRAIN_CLIENT=claude-code node /path/to/second-brain/integrations/hooks/brain-hook.mjs stop" }] }
    ]
  }
}
```

Use `SessionEnd`, not `Stop`. `Stop` fires after every reply and would capture a note each time.

### Codex

Codex reads lifecycle hooks from `~/.codex/hooks.json` or a project's `.codex/hooks.json`, in the same shape as Claude
Code. Its `Stop` event fires after each turn, and its payload carries `last_assistant_message`.

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "BRAIN_CLIENT=codex node /path/to/second-brain/integrations/hooks/brain-hook.mjs start" }] }
    ]
  }
}
```

To capture at the end of a turn, add the same entry for `Stop` with `stop` as the argument. To capture less often, use
Codex's `notify` setting in `config.toml`, which passes its JSON as the last argument.
The script reads that too.

```toml
notify = ["node", "/path/to/second-brain/integrations/hooks/brain-hook.mjs", "stop"]
```

Check your Codex version's hook documentation if an event name differs.

## Revoking access

- **OAuth connections.** Each connected agent holds a grant: the workspaces and write permission you chose. Open
  Settings in the dashboard to see every connected agent and disconnect one. Disconnecting deletes the grant, forgets
  your consent, and revokes the agent's stored tokens. Its next MCP or REST request fails with 401, and connecting it again
  shows the consent page. An unused connection also lapses on its own when its refresh token expires after 180 days.
- **Tokens.** Revoke in the dashboard. A revoked token fails on its next request.

## Connect think-agent through a Cloudflare service binding

Deploy Second Brain first. In think-agent's Cloudflare config, add this entry to `worker.env` on the same account.
Replace `second-brain` with the deployed Worker name if you set `BRAIN_WORKER_NAME`.

```ts
SECOND_BRAIN: bindings.worker({
  worker: "second-brain",
  exportName: "ThinkAgentEntrypoint",
}),
```

Redeploy think-agent. The binding grants read and write access to every workspace, including future ones.
Writes default to `personal`. History records the actor as `binding:think-agent`. Only give this binding to
a Worker you trust with all notes. Management tools are unavailable even if called by name.

```ts
const { instructions, tools } = await env.SECOND_BRAIN.catalog();
const result = await env.SECOND_BRAIN.call("recall", { query: "project decisions" });
if (result.isError) throw new Error(result.text);
```

Each tool has a name, description and JSON input schema (`inputSchema`). Second Brain validates inputs on
every call. The binding needs no token. Public MCP and REST clients still need authentication.
