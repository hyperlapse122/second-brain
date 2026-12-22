# MCP tools

The MCP server (`/mcp`) exposes every dashboard feature except the browser-only ones. The source of truth is `apps/web/src/server/mcp/tools/`. `apps/web/src/server/mcp/parity.ts` maps each dashboard server function and API route to a tool, and `parity.test.ts` fails when a feature has no mapping or a mapped tool does not exist. Add a feature to the table in the same change that adds its tool.

## Who sees which tool

| Grant | Sees |
| --- | --- |
| Read-only | Read tools only. |
| Scoped (some workspaces) | Read and write tools, limited to its workspaces. |
| Full owner access (all workspaces, writable) | Everything, including the management tools marked **owner**. |

Management tools are not registered for scoped or read-only grants, and write tools are not registered for read-only grants. Every domain function checks the caller's `Access` again, so a bypassed registration still fails with `forbidden`. Tools return compact text plus `structuredContent`. A domain error comes back as `isError` with a plain message.

A `container` argument takes a container id, an exact container name, or `inbox`. Without a `workspace`, a name must match exactly one container the grant can see.

## Capture (CODE: Capture and Organize)

| Tool | Access | Purpose |
| --- | --- | --- |
| `remember` | write | Save a memory (decision, fact, task, idea) to a workspace and container. |
| `append` | write | Add a timestamped paragraph to a note. |
| `update` | write | Edit content, title, tags, kind, or due date. Pass `expected_version` (from `get`) to fail instead of overwriting a newer change. |
| `move` | write | File a note into a container or workspace, or back to the Inbox. |
| `accept_suggestion` | write | File an Inbox note into the classifier's suggested container. |
| `set_status` | write | canonical, draft, or deprecated. |
| `resolve` | write | done, reopen, snooze, clear_due, deprecate, confirm. |
| `pin` | write | Pin or unpin a note. |
| `link`, `unlink` | write | Explicit relationships between notes. |
| `forget` | write | Move a note to the trash. |
| `restore` | write | Bring a note back from the trash. |
| `undo` | write | Reverse a note's last change. Calling it again steps further back; an undo is never itself undone. |

## Retrieve (CODE: Express)

| Tool | Access | Purpose |
| --- | --- | --- |
| `recall` | read | Hybrid semantic and keyword search, filtered like `list_recent` by container, kind, status, tag, or trash. |
| `ask` | read | Prose answer with `[note_id]` citations (RAG over the caller's scope; needs an LLM key). |
| `get` | read | One note in full, with summary, highlights, and links. For a mail note, `original: true` also reads the email from the mailbox. |
| `list_recent` | read | List notes by container (`inbox` shows suggestions), kind, status, tag, due, or trash. |
| `connections` | read | Notes linked to a note. |
| `history` | read | Versions and event log of a note, without versions from workspaces the grant cannot read. |
| `brief` | read | Overdue, upcoming, Inbox, quiet projects, pending cleanup proposals, latest review. |

## Distill (CODE: Distill)

| Tool | Access | Purpose |
| --- | --- | --- |
| `set_summary` | write | Write the summary and highlights yourself. |
| `redistill` | write | Re-run the app's classification and summarization (LLM). |
| `weekly_review` | read | Read the latest review, or list several with `limit`. |
| `generate_weekly_review` | write | Write a review for a workspace now (LLM). |

## Cleanup proposals (CODE: Organize)

The dream pass, nightly or on request, unifies tag spellings by itself and queues every other fix instead of making it. See "Dreaming" in `architecture.md`.

| Tool | Access | Purpose |
| --- | --- | --- |
| `list_proposals` | read | Merge, supersede, tag-spelling, project-archive, and inbox-move proposals, filtered by workspace or status (`pending` is the queue). |
| `run_dreams` | write | Look for cleanups now, one round of up to 10 judged pairs (LLM). Unifies tag spellings at once (`applied` counts them) and queues the rest (`created`). Call it again while `more` is true. |
| `resolve_proposal` | write | `apply`, `dismiss`, or `revert` one proposal. A proposal whose notes or containers changed turns stale and changes nothing; a revert is refused once a touched note or container was edited, or once the trash purged a note. A note pair judged `distinct`, or whose pending proposal went out of date, is judged again after either note changes. A proposal that is `applying` or `reverting` is in progress and refuses any other action until it finishes. |

`brief` also reports how many proposals wait.

## PARA structure

| Tool | Access | Purpose |
| --- | --- | --- |
| `list_workspaces` | read | Workspaces this grant may use, with counts. |
| `create_workspace` | **owner** | New hard scope. |
| `update_workspace` | **owner** | Rename, recolor, archive, or reactivate. |
| `list_containers` | read | Projects, areas, resources. |
| `get_container` | read | One container in full. |
| `create_container` | write | New project, area, or resource. |
| `update_container` | write | Edit, archive (`status: archived`), or restore. |

## Operations

| Tool | Access | Purpose |
| --- | --- | --- |
| `notify` | write | Push notification to the owner's devices. `url` must be an in-app path such as `/notes/n_abc`. |
| `list_tokens`, `create_token`, `revoke_token` | **owner** | Personal access tokens. The secret is shown once, in the create result. |
| `list_integrations`, `sync_integration`, `set_integration_paused`, `delete_integration` | **owner** | Notion, iCal, IMAP, Microsoft 365, Google Drive, and GitHub mirrors. A Microsoft 365 row mirrors Outlook mail and Teams chats through one sign-in. `list_integrations` returns `mail` for mailboxes and `chat` for Microsoft 365 rows, each the current policy. |
| `create_integration` | **owner** | Connect a source. The credential travels in the tool arguments, so it lands in the conversation transcript. A Microsoft 365 (`m365`), Google Drive (`google`), or GitHub (`github`) row takes no secret. The owner signs in to a Microsoft 365 or Google row on the row, and to GitHub once under 설정 → 계정, which every GitHub row reads through. No tool starts or disconnects a sign-in. A GitHub row needs `config.scope.repos` with at least one owner or `owner/name` repository. |
| `list_github_owners` | **owner** | The owners a GitHub row can mirror, as the signed-in account sees them: itself and its organizations, each with what the GitHub App is installed on there, and the address that installs it elsewhere. Read-only. |
| `update_integration` | **owner** | Rename an integration, replace a Google row's Drive selectors with `drive.sources` (the next sync lists everything again and removes notes of files that no longer match), replace a GitHub row's scope with `github` (`repos` has to name at least one owner or repository), and change a mailbox's `mail` policy (heuristic or Clef model, instructions, threshold, attachments) or a Microsoft 365 row's Teams `chat` policy (`triage.mode` model, heuristic, or all, with the same model, instructions, and threshold; `model` is the default and skips days that hold only small talk, and migration 0012 switched the Teams rows of that time to it). `chat` is rejected for other providers. |
| `get_inbound_email`, `set_inbound_email` | **owner** | Per-workspace inbound-email allowlist and container. |
| `export_brain` | **owner** | Summary, or JSON in bounded chunks (optionally per workspace). |
| `import_brain` | **owner** | Import export chunks in order; existing ids are skipped. |

## Excluded on purpose

These dashboard functions have no MCP tool because they only make sense in a browser: `getSession`, `logout` (the dashboard cookie session; MCP clients use OAuth or tokens), `startIntegrationLoginFn` (the Microsoft 365 and Google sign-ins run in the owner's browser), and `getPushConfigFn`, `subscribePushFn`, `unsubscribePushFn` (a browser's VAPID key and its push subscription).
