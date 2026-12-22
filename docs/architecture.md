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
    container, extracts a due date, embeds the note, finds duplicates, and adds related links. The classifier is a
    TanStack AI tool loop (see Ingest tools): it can read the pages a note names and query connected MCP servers
    before it answers.
  - **Distill.** Progressive Summarization stores `highlights` (layers 2 and 3) and `summary` (layer 4) for long
    notes.
  - **Express.** "Ask" answers with RAG over the notes the caller may read. The answer can be saved as a new note.
    In the dashboard chat, Ask also keeps memory current. When the owner says an answer is stale, Claude proposes
    `update_note`, `deprecate_note`, or `capture_note` (with `supersedes`). Each write is a TanStack AI
    `needsApproval` tool: the chat shows a diff card and runs the domain function only after 승인. A 되돌리기 button
    then calls `undoNoteFn`, or `trashNoteFn` for a captured note. MCP `ask` stays read-only.
  - **Persistence.** Dashboard conversations live in D1, not browser storage: `withPersistence` writes the
    transcript on the server and `reconstructChat` serves it back on mount, so a reload and a second device show the
    same thread. The Ask page lists recent conversations (newest 50, titled by the first question) and deletes one with
    its transcript. A pending approval does not survive: the stored turn drops its unanswered tool call (a transcript
    that still ends that way shows 중단됨), and a reply still streaming is not rejoined. MCP `ask` is ephemeral.
  - **Dreaming.** The nightly cron (`30 18 * * *` UTC, 03:30 KST), or the owner at any time, looks for fixes and stores them in
    `dream_proposals`. It applies tag unifications (`retag`) itself. It changes nothing else: the owner applies, dismisses, or
    reverts each proposal at `/dreams` (`resolveDreamProposalFn`, MCP `resolve_proposal`). Five kinds exist. Each has one entry in the registry in
    `server/domain/dreams/kinds.ts` that owns its apply and revert, so no other file switches on the kind.
    - **Running it now.** 지금 정리 on `/dreams` (`runDreamsFn`) and MCP `run_dreams` run one round
      (`runDreamRound`): the same pass, over the workspaces asked for, limited to 10 judgments that all start within
      30 seconds. The result says `more` when the round got somewhere and work is left, and the caller asks for the next
      round. Each round is its own request, so it has its own D1 query limit, and what is left lives only in the tables: closing
      the page loses nothing. The nightly run is limited to 60 judgments that start within 8 minutes. Two runs may overlap;
      `unique(workspace_id, key)` keeps one proposal, at the cost of a repeated model call.
    - **merge** and **supersede** come from every inferred `relates_to` and `duplicate_of` link (enrich stores one from
      similarity 0.78 up). Pairs go to the smart model, one call each and 4 at once, with each note cut to 12,000 characters. A
      verdict of `duplicate` proposes merging into the older note (the model writes the merged text; the other note
      goes to the trash and a `supersedes` link joins them; an unfiled older note takes the other's container when that is active). The kept note
      takes over the pin and the explicit links of the trashed note, which the trash would otherwise purge after 30 days. The copied
      links carry `carried_from`, so a revert deletes only them, and `note_versions.pinned` lets `undoNote` put the pin back. A link
      the kept note already has explicitly stays as it is. When the trashed note has an `external_url` the merged text lacks, the
      proposal adds it at the end of the text. It covers notes that are pieces of one subject, not only
      repeats. A pair is never merged when the model saw only the start of a note or when the note to be trashed is an open task.
      `supersedes` proposes deprecating the outdated note and linking the pair. `distinct` stores nothing.
      `dream_pairs` records the versions of the two notes at which each unordered pair was judged, and a pair comes back only
      when it has no row or either note's version differs, so a pair judged `distinct` is judged again after an edit
      (tags included), and two links of one pair count once. New and changed pairs share one queue ordered by the time
      they became candidates (a new pair's earliest link, a changed pair's latest edit). Pairs a model may not read
      (across workspaces, a review, mail or mirror notes), pairs with a deprecated note, and pairs the owner already decided never
      become candidates. A pair that touches a note of a waiting proposal is held back until the owner decides, because
      applying one proposal would make the other stale (overlapping runs can still queue both). A note waits until its enrichment is done. If a note of a waiting proposal changed since, the proposal
      turns stale and its pair is judged afresh. A failed model call sends its pair to the back of the queue, and a run gives up after 3 of them.
      Mail, mirrors, and reviews never reach the model, because a merge writes model text into a note.
    - **retag** needs no model. Tags that differ only in `-`, `_`, or spaces are grouped, and the most used spelling
      wins (ties: shortest, then alphabetical). It needs no approval, and no setting turns it off: `runRetags` stores the proposal and
      applies it through `resolveDream`, so it can be reverted like any other. The latest decision on a group outranks usage, and a unification
      counts from when it started, so a revert the owner asked for while it was writing is the later one. After an
      applied unification its spelling stays the target, so two spellings never take turns. After a dismissed one, or one the
      owner asked to revert (`revert_requested_at`, set even when the revert is refused or fails), the group is left alone, whichever direction or spellings the proposal named. A proposal already waiting is applied when it still fits, and
      turns stale when another replaces it. One whose apply fails before any write stays `pending`, and the next run tries it again.
      After a later failure it is `applied` for the notes it wrote, and the next run unifies the others.
      A rewrite raises note versions, so `rebaseOnTags` moves the `basis` of waiting proposals and the versions in `dream_pairs`
      along with it, and `retagWaitingMerges` rewrites the tags of waiting merges. A revert moves the versions the same way, and
      `respellWaitingMerges` gives each waiting merge of an undone note the spellings its notes hold again, also when the merge was proposed after the unification. An applied proposal does not move along: once a later
      unification rewrites one of its notes, it can no longer be reverted. A group that would rewrite more than 100 notes is skipped, and so are
      mirror, mail, and review notes, whose sync resets their tags. Apply reads the notes at that moment. A
      group starts only when the run's D1 query budget covers its worst case and leaves 200 queries for the later phases. The next run does the rest.
    - **archive** and **move** need no model either; they run per active workspace, ahead of the pairs. A rule cites
      facts the owner can check, and a wrong "done" verdict from a model costs more than a dismissed proposal. Archive
      proposes `status = archived` for an active `project` whose deadline passed a day ago or more, or whose latest
      activity (the newest edit of a live note in it, or the container's own last edit or creation) is 14 or more days old. Move proposes filing an inbox note (no container, not a
      review, mirrors included) created a day or more ago into the active container of the same workspace that enrich's
      `suggestion` names with `type: existing`. It only re-proposes enrich's own suggestion after the owner left it
      waiting, so it never disagrees, and a suggested new container is left alone. Oldest first. Keys are `archive:<containerId>` and `move:<noteId>:<containerId>`. When a tag
      spelling or a quiet project comes back after its proposal was applied, the new proposal takes the key with `#2`, then `#3`,
      so the applied row stays revertible. A
      container has no snapshots: `containers.version` is bumped by every `updateContainer`, `basis` and `applied`
      hold container versions beside note versions, and that is all the history a revert needs. Archive applies in one
      guarded batch (the container update at its basis version, then the record into `applied`), and reverts in one
      batch (the update at the applied version, then dropping it from `applied`), so a revert cut short never leaves a
      restored container listed. A move applies as a note write that sets only `containerId` (the suggestion stays, so a revert leaves the note in the inbox with it) and reverts with `undoNote`.
    - **Queue.** `unique(workspace_id, key)` makes the pass idempotent: a rerun or a crash never duplicates a row, and
      a dismissed proposal is never proposed again, while a `stale` one is replaced by the new proposal under a new id,
      so a client holding the old id cannot apply content it never saw. `basis` holds the note versions the proposal
      read; apply marks the row `stale` and changes nothing when any differs, and writes a note only at its basis
      version. The status is a state machine, and each move is a conditional update, so applying twice does nothing the
      second time: apply goes `pending → applying → applied` and revert goes `applied → reverting → reverted`. Only the
      request that wins the claim into `applying` or `reverting` touches notes; any other action on that row is refused
      (a repeat of the same action returns the row). Each note write lands only while the row is still `applying` under
      its own claim, and records its version into `applied` in the same D1 batch, so no write goes unrecorded and a
      handler whose row was settled, or settled and claimed again, writes no further note. The links apply
      writes carry the same condition, so such a handler adds no link either. A merge trashes a duplicate only
      at its basis version. An error after a write leaves the row `applied`, so 되돌리기 undoes what was
      written; an error before any write puts it back to `pending`. Revert is refused, and the row shows no 되돌리기
      button, once the trash purged a note it needs, such as a merged duplicate after 30 days. Revert claims after checking that no note in
      `applied` changed since (a note an interrupted revert already undid counts as unchanged), uses `undoNote` per note
      at the version `applied` holds, so an edit made meanwhile is not undone, skips a note already undone, and drops
      each from `applied` (only while `reverting` under its own claim); an error puts the row back to `applied` with the
      notes not yet undone, so a retry finishes them. A claim is dated by `resolved_at`, which a move to `applied` keeps; one older than 10 minutes
      belongs to a dead worker and is settled, by the owner's next action on that row, by `/dreams` and MCP
      `list_proposals` for the rows they list when the client can write, and by the nightly run for every row: `applying` becomes `applied` when
      it recorded a write and `pending` when not, and `reverting` becomes `applied`. A younger claim shows as in
      progress with no action buttons. Apply inserts its
      `supersedes` link with `note = 'dream'` and leaves a link that already exists alone, so revert deletes only links
      the dream created. One push, "정리 제안 N건 · 태그 통일 N건", goes out only on nights that queued or unified something, and names only the parts that happened.
- **Mentions.** The capture box, the inbox instruction box, the note body editor, and the Ask question open an `@`
  menu of workspaces, PARA containers, and notes. It opens only at the start of the field or after whitespace or
  `([{`, so `a@b.com` never does. The query runs to the caret (spaces allowed, at most 40 characters, no newline).
  Escape closes it and keeps the text. While an IME composes, including Safari's keyCode 229 Enter that ends a
  composition, an open menu leaves every key to the IME, so neither the menu nor the field's own handler (Ask's send) sees it. It is a WAI-ARIA combobox: focus
  stays in the field, and Enter or Tab picks. A target's type sets its meaning in every input: a workspace or
  container is *where* (a destination, or an Ask search scope) and a note is *relates to*. Inputs differ only in timing.
  The capture box sets its selects and drops the token. The inbox box offers its own workspace only: a container
  name goes into the instruction, and an instruction that is only that name moves the note without a model call; a
  note pick links at once (`linkNotesFn` with `keepExisting`, so a link already there keeps its type and note). Switching
  to another inbox note starts a fresh box. The editor offers notes and writes `[title](/notes/<id>)`. Ask also writes
  `[name](/para/<id>)` and `[name](/?ws=<slug>)`, which its `recall` tool reads as `container` and `workspace` (the
  page's workspace scope still wins). `shared/mention-links.ts` holds the one grammar that writes and reads these
  links; an image `![alt](…)` with the same href is a picture, so it is neither shown as a mention nor made a relation.
  A note link in a body becomes a one-way `relates_to` from the note being
  written, on save, only in `captureNoteFn` and `updateNoteFn` (through `linkMentionedNotes` in the domain layer);
  removing the link never unlinks. Linking runs after the write and is best-effort: a trashed target is skipped, a
  failure is logged with `console.error`, and the save never rejects because of it. The menu never
  creates anything, so an unknown name stays text. Notes come from `listMentionNotesFn`, a `LIKE` on title and content
  that avoids recall's embedding on each keystroke. MCP is untouched, and the domain `captureNote` and `updateNote`
  ignore body links.

- **Weekly Review.** A cron job writes a review note for each active workspace. The review covers:
  - inbox items to process
  - overdue and upcoming tasks
  - projects that have gone quiet

- **Integrations.** Each connection writes into one workspace and, optionally, one container. Supported sources:
  - **Notion.** Mirrors pages using an internal integration token.
  - **Calendars.** Reads secret iCal URLs from Google, Outlook, or iCloud.
  - **Email over IMAP.** Logs in with an app password over `cloudflare:sockets`.
  - **Microsoft 365.** One integration per workspace, and one sign-in that feeds every Microsoft source the row
    reads: Outlook mail, Teams chats, and the Outlook calendar. The authorize request asks consent for Graph (`Mail.Read`,
    `Chat.Read`, `Calendars.Read`, `Files.Read.All`),
    Azure RMS, and the MIP sync service at once. Each source keeps its own cursor under its key (`cursor.mail`,
    `cursor.chat`, `cursor.calendar`), mail and chats their own policy (`config.mail`, `config.chat`), and each writes
    notes under its own `source` (`m365` for mail, `teams` for chats, `outlook-calendar` for events). One run syncs all
    three; a source that fails does not hold back the others, and the run
    then reports a lost sign-in first, else every failed source's error. A refresh names no source's scope
    (`User.Read offline_access`): Entra v2 access tokens carry every Graph scope the account consented to. Before a
    source runs, the sync checks the token's granted scope against the one the source declares (`Mail.Read`,
    `Chat.Read`, `Calendars.Read`). A source whose scope is missing, for example `Calendars.Read` on a login from before
    it was asked for, is skipped with an error naming it (메일, Teams 채팅, 일정) that says to sign in again, while the
    others keep syncing. A Graph 403 from a source reads the same way. A token is never refreshed only because a scope
    is missing. Only a dead refresh token (`invalid_grant`) sets the row to `signin`. Mail is polled from the Graph inbox oldest-first
    from a cursor of (newest `receivedDateTime`, ids handled at that stamp). It is an Entra **public client** with PKCE and no client
    secret, so `tenantId` and `clientId` are plain config and a row can be inserted straight into D1 with
    `secret_enc = ''` and status `signin`. The owner presses 로그인; `/api/integration-oauth/callback` (owner session
    required, single-use `oauth_state`) redeems the code, reads `/me` for the UPN, and stores the tokens, AES-GCM
    encrypted in `secret_enc`. Every token write is a compare-and-swap (`integrations/secret.ts`), so a cron sync and a
    dashboard sync refreshing together cannot erase each other. A refresh that fails with `invalid_grant` sets the row
    back to `signin`, and scheduled syncs skip it until the owner signs in again. `Files.Read.All` lets Ask and the
    MCP `read_linked_file` tool read a OneDrive or SharePoint file a note links to, on demand and never mirrored (add
    it to the Entra app's API permissions). Only the authorize request asks for it, so a login from before it keeps
    syncing and a file read tells its owner to sign in again.
  - **Google Drive.** One integration per workspace; a second workspace needs a second row with its own selectors. The
    owner signs in once (`access_type=offline`, `prompt=consent`, PKCE; scope `drive.readonly`, which also covers
    exporting Docs and Sheets) through the same `/api/integration-oauth/callback`, with the `GOOGLE_CLIENT_ID` and
    `GOOGLE_CLIENT_SECRET` Worker secrets (never the `GOOGLE_AGENT_*` client). Tokens live in `secret_enc` like
    Microsoft 365's, written by compare-and-swap. `config.sources` picks what is mirrored, any mix of `shared` (files
    shared with the owner), `folder` (everything under a folder, found by walking `parents`), and `drive` (a shared
    drive). A pasted folder or shared-drive URL or a raw id is accepted in the dashboard; a file URL is refused.
    The cursor is a state machine and carries a fingerprint of the account and selectors it was made for, so a cursor
    saved for other selectors or another account is ignored and the sync starts over (saving unchanged selectors
    changes nothing). `{}` takes `changes.getStartPageToken` and enters `import`, a queue of listings, one per
    selector: `shared` lists `sharedWithMe = true` (`corpora=user`), `drive` lists one shared drive (`corpora=drive`,
    `driveId`), and `folder` lists `'<id>' in parents and trashed = false`, and every folder that listing meets goes to
    the front of the queue, so a folder's tree is read depth first. A folder listing carries the shared drive its
    folder sits in (`driveId`, or `null` for one outside any shared drive) and uses `corpora=drive` with that
    `driveId` when there is one, `corpora=user` otherwise, because `corpora=user` may miss files in a shared drive.
    Folders met inside a listing inherit the file's `driveId` (or `null` under a folder listed as the owner's own), and
    a folder whose drive listing answers 404 on its first page, as it does for an owner who may open the folder without
    being a member of its drive, is listed again under `corpora=user`. A selected folder is asked once with
    `files.get(fields=id,driveId)` as its listing starts, with the answer kept in the queue entry. No listing uses `corpora=allDrives`, so Drive never
    reports `incompleteSearch`. Listings are ordered by `modifiedTime` ascending: for large collections Drive recommends `modifiedTime desc` and
    warns against `createdTime`, and ascending is used anyway because it keeps an edit made during a
    listing from hiding behind a page boundary. A listing page the sync stops in is saved with its
    page token; a token Drive rejects makes that one listing start again from its first page. When the queue is empty,
    `sweep` takes each note no listing marked seen, asks Drive for its file (`files.get`), and removes the note only if
    Drive says the file is gone, trashed, or outside the selectors; a note whose file still matches is marked seen and
    kept. Checks and removals share a cap of 15 per run. `changes` then follows `changes.list` (`includeRemoved`,
    `supportsAllDrives`, `includeItemsFromAllDrives`, and a `fields` mask that names `driveId` and `time`) from the token
    taken before the import and keeps `newStartPageToken`. A file change is applied directly: the file is mirrored when a selector matches it (a `folder`
    selector walks `parents`, at most 100 folder lookups per run; a file the walk cannot place yet waits for the next
    run, and the cursor remembers each change it applied on the page by file and entry `time`, so a page Drive reorders
    meanwhile, because it keeps one entry per file, skips only the entries that were done, with no reliance on the page
    being ordered by time) and its note
    is removed otherwise. A file's own
    add or edit gives its folder no change, but a folder's own entry changes when it is created, renamed, moved,
    starred, shared, or first opened. So a change to a folder that is a selected folder or sits under one adds a
    listing of that folder to the cursor's `rescan` queue, which is read, subfolders included, before the feed goes on;
    a rescan mirrors files and never sweeps. A `drive` change rescans that drive only when the row selected it and it
    still exists. A page token that `changes.list` no longer accepts (404, 410, or a 400 that blames `pageToken`)
    starts a new import. A week after an import finishes (`lastFullImportAt`, set when its sweep ends) the sync starts a new import from a fresh start token.
    Per page the sync reads the mirrored versions in one query and marks an import page's files seen in one write; the
    per-run D1 and subrequest arithmetic is in the doc comment above `MAX_PAGES_PER_RUN` in
    `server/integrations/google.ts`. Notes are `reference` notes with source `google`, tags `drive` and
    `drive:<doc|sheet|slides|file>`, versioned `modifiedTime|name`, so an edit or a rename updates the note in place.
    Docs export as Markdown, Slides as plain text, Sheets as xlsx converted by `env.AI.toMarkdown` (CSV carries only
    the first sheet), and other files are downloaded and converted within the attachment caps; folders, shortcuts, and
    forms make no note. A run reads at most 10 files, so a large Drive finishes over several cron runs. Only a lost
    sign-in, a failed token request, or a 429, 5xx, or quota answer from Drive ends a run. A file whose read fails for
    any other reason (a timeout, a dropped connection, a refusal of that file) is stored under a version marked
    `failed:<n>:<version>`, so the next pass over the file reads it again; the third failed attempt stores the real
    version, and the file is read again only when it changes. A file with no note yet gets one that says why; a note
    that already has the file's text keeps it. A file whose read stopped the run twice (out of memory or CPU) is
    skipped by the progress record on the third pass and gets the same treatment with the reason `건너뜀 (처리 중
    중단됨)` and the real version stored, so it is read again only when it changes. A selected folder or shared drive whose first listing page answers 404
    (deleted, or no longer shared) lists nothing, and the sweep asks Drive about each of its notes.
    Staleness: an edit, a new file, a deletion, or an unshare of a selected file reaches the notes within the cron
    cadence once the change feed shows it. A folder moved into a selection is listed again from its change, so it
    follows the same cadence plus the time to list its tree. A folder moved out of a selection, a deselected source,
    and a file whose change Drive never sent keep their notes until the next import ends (at most a week, plus the
    runs the import and its sweep take; changing the selectors starts the import at once). A failed read is retried on
    any run in the `changes` phase that has reads left after the feed is drained or stopped (a Drive failure during a
    retry ends the retries, never the run, and a note whose file Drive cannot settle goes to the back of the line): it looks up to that many
    notes stored under a `failed:` version (least recently tried first, one query), asks Drive for each file, removes
    the note of a file that is gone, trashed, or no longer selected (within the removal cap), and reads the others
    again. A file whose read failed in the same run waits for the next. During an import, a failed read waits for the
    import to reach `changes`, or for the file to change. A shared drive or folder the
    owner lost access to makes its listing fail with a 404, so the row shows the error until the selectors change.
    A refresh token Google rejects (`invalid_grant`) puts the row in `signin` with a message asking the owner to sign
    in again. While the Google Cloud OAuth app is in Testing status, Google expires refresh tokens after 7 days;
    publish the app (In production) to stop that, see `infra/terraform/README.md`.
  - **GitHub.** The owner signs in once, and each workspace has its own integration with its own scope, so a work
    organization and personal repositories stay in separate workspaces. The sign-in goes through a GitHub App
    (`GH_APP_CLIENT_ID`, `GH_APP_CLIENT_SECRET`) with read-only access to issues, pull requests, and discussions, on the
    shared `/api/integration-oauth/callback`. A personal access token was ruled out: one that can read private
    repositories everywhere can also write to them. The price is the notification inbox, which GitHub opens only to
    classic personal access tokens, so the sync finds the same threads by search.
    - **Account sign-in.** `account_connections` holds one row per account provider (GitHub only; Microsoft 365 and
      Google keep their tokens on each integration row). It is the only owner of the sign-in: a GitHub integration row
      holds no token. 설정 → 계정 starts, restarts, and disconnects it, and names the workspaces that read through it.
      A GitHub row is due only while the connection is `active`, and the dashboard and `list_integrations` show it as
      `signin` otherwise. Disconnecting deletes the connection; rows and notes stay.
      A sync or a callback that was under way then writes nothing to a connection made after it, which differs in
      `created_at`.
    - **Scope.** `config.scope` is `involvement` (`mine`: what the account opened, is assigned to, was mentioned or
      asked for a review in, or commented on; or `all`) and `repos`, a list of `owner` (that whole owner) or
      `owner/name`. A row has to name at least one, because one sign-in reaches every owner and a row without one would
      collect what belongs in another workspace. The signed-in account is an owner like an organization, and two
      workspaces may pick the same owner. A row stored without an owner fails before any request until one is picked;
      its notes stay. A changed scope, another signed-in account, or repositories added to the app's installations
      starts over from 14 days back; notes already made stay (see Recheck).
    - **Owners.** The dashboard and `list_github_owners` ask GitHub each time for the signed-in account, the accounts
      the app is installed on (`/user/installations`), and the organizations (`/user/orgs`). GitHub's answer to the
      last for a GitHub App's token is not certain, so a 403 or 404 there leaves the installations alone, unless it is
      a rate limit, which fails the list. An owner without an installation shows public repositories only. The dashboard
      also takes an owner or `owner/name` that is not in the list, such as a public repository of another organization.
    - **Reading.** Two GraphQL searches, one for issues and pull requests and one for discussions, each with its own mark
      in the cursor. A mark moves through time in windows of at most 100 items, and passes a window only when one run read
      all of it and wrote what changed. It never follows the items' own `updatedAt`, because the search index can order an item by a
      time days older than that. An answer carries each item with its latest comments and reviews, so an item costs no
      request of its own. A new row starts 14 days back. A run reads at most 4 pages of 25 and writes
      at most 10 notes. An item is read once it has been quiet for 30 minutes, so a busy pull request is written once, not
      once per comment, and the search index has caught up.
    - **Notes.** One `reference` note per item, source `github`, tags `github` and `github:<issue|pull|discussion>`. The
      version is a hash of the note's text, so an update that changes nothing in it writes nothing. A closed or merged
      item updates its note in place. Bots' comments are left out, and an item that a bot opened and no person answered
      makes no new note; there is no model triage. A diff is never stored, so a force push has nothing to correct. A deleted
      comment leaves the note at the next recheck.
    - **Recheck.** Each run reads the items of the 10 notes checked longest ago again by id, so a note stays current after
      its item stops involving the account, such as when a review request is withdrawn. An item GitHub no longer has
      deprecates its note, as with mail, but only while its repository is still visible; an uninstalled app or a lost
      permission changes nothing. A note whose repository `config.scope` no longer covers stays as it is, and catches up
      when its owner or repository is picked again.
    - **Refresh.** A refresh token works once, and every workspace's run shares this one. A run whose refresh is
      refused reads the stored login up to 5 times, 2 seconds apart, and adopts the tokens another run stored. If none
      appear, the connection becomes `signin` with the reason, unless a sign-in finished meanwhile, and the run's row
      records an `error`.
  - **Teams chats (part of Microsoft 365).** Read through the same sign-in as mail, with delegated `Chat.Read` (add it
    to the Entra app's API permissions). One note per chat per Seoul day (`teams:<chatId>:<YYYY-MM-DD>`), holding a
    summary and a capped transcript; a day is rebuilt when a message in it is added, edited, or deleted. The cursor is
    the newest last-message time handled plus, per chat, the newest `lastModifiedDateTime` already mirrored. A 404 on the
    first page of a chat's messages means the chat is gone; on a later page the read is incomplete, so the chat's notes
    and mark stay as they are, the other chats go on, and the next run reads it again. It is not
    a mail source: the mail deletion probe skips chat notes, and there is no original to read back from a mailbox.
    `config.chat` holds the chat policy, which exists to keep small talk (잡담) out of the brain. Its `triage.mode` is
    `model` (the default: the Clef decision model with the same model, instructions, and threshold fields as mail,
    judging one chat day on its transcript; the model sees the first and last 3,000 characters of a long day),
    `heuristic` (skip days that only bots or apps wrote), or `all` (every day with a readable message). Migration
    `0012_teams_chat_triage_model` switched every Teams row that existed then to `model`, keeping its other chat and triage
    fields. A day is kept when the keep probability reaches the threshold, with one gate and no category-based drop; a
    failing model falls back to the heuristic. Chat categories are `action_required`, `decision_or_update`, `meeting`,
    `document`, `notification`, `small_talk`, `personal`, and a kept note is tagged `chat:<category>`. The decision
    runs once, when the note would be created, and before the summary, so a dropped day costs no summary. An edit of
    a kept day rebuilds it without asking again. A dropped day is not recorded, so each later change to it asks the
    model again and a day that grows meaningful can then be kept. Switching the mode later does not bring dropped days
    back: a skipped day returns only when a message in it changes.
  - **Outlook calendar (part of Microsoft 365).** Read through the same sign-in with delegated `Calendars.Read` (add it
    to the Entra app's API permissions). Only the authorize request asks for it, so a login from before it keeps
    syncing mail and chats, and the calendar part fails the row with a sign-in-again message until the owner consents.
    Each run reads Graph `calendarView` (recurring events already expanded, immutable ids, UTC times) from fourteen days
    back to thirty days ahead, and writes one `meeting` note per occurrence under source `outlook-calendar`
    (`outlook:<eventId>|<startMs>`, version `changeKey`). The lookback is fourteen days so that the first sync after a
    sign-in imports the recent meetings. An iCal feed keeps a lookback of two days. A run writes a limited number of
    notes. It writes upcoming events first, soonest first, and then past events, most recent first. So past events never
    delay upcoming ones. The brief never lists a past calendar event, from either calendar source, as overdue. A future
    occurrence that was cancelled or left the window trashes its note; a window cut short by the page cap removes
    nothing. The cursor is `cursor.calendar = { syncedAt }`. While the workspace has a live iCal row on an Outlook host,
    the calendar part fails with a message asking the owner to remove that row, so one event never lands in two notes;
    removing the iCal row keeps the notes it made.
  - **One mail pipeline.** IMAP and Microsoft 365 both produce raw RFC 822 bytes (Graph `/me/messages/{id}/$value`) and
    share `integrations/mail/`: parse, triage, attachments, summary, note text. `config.mail` holds the `MailPolicy`:
    - **Triage.** `heuristic` skips mail that looks automated. `model` asks a Workers AI Clef decision model
      (`clef-flash`, `clef`, `clef-2`) whether the mail is worth keeping, with the owner's instructions and a
      probability threshold. If the model fails, the heuristic decides, so mail is never dropped silently and a sync
      never fails. Kept notes are tagged `email` and `mail:<category>`.
    - **Summary, not the mail.** A mail note stores the header, `메일 ID`, a link that opens the mail (Graph `webLink`
      for Microsoft 365, a Gmail search link for Gmail over IMAP), a summary under `## 요약`, and the attachment names
      under `## 첨부`. The fast model writes the summary from the whole mail; without an LLM, or if it fails, the note
      keeps the first 800 characters of the body. So a long mail never overflows a note.
    - **Originals on demand.** `integration_items.locator` keeps where the mailbox has the mail (an IMAP mailbox,
      UIDVALIDITY, and UID; an immutable Graph id). Enrichment, Ask's `read_original_mail`, and MCP `get` with
      `original: true` find the mail through the provider's `MailSource` and render it whole; the body and attachment
      caps keep it under about 140,000 characters. Reading never changes a note. The first enrichment after a sync gets
      the original in memory instead of reading the mailbox again.
    - **Deletion.** Each sync checks the 20 mirrored mails checked longest ago (`checked_at`), plus gone ones once a
      week, and sorts each into present, gone, or unknown. A mail that first goes missing deprecates a canonical note
      and sets `source_deprecated`; a mail that comes back restores only a note so marked. The owner's own status
      changes stay as they are. IMAP follows a moved
      mail by Message-ID through INBOX, archives, and every other folder, and calls it gone only when it is nowhere or
      only in trash or junk; a mail it cannot search for everywhere is unknown. Graph calls a 404, or a message only in
      Deleted Items or Junk Email, gone. Unknown changes nothing, and a session that throws ends the check for that run.
    - **Attachments.** With `attachments` on, `env.AI.toMarkdown` turns PDFs, Office files, images, and the like into
      text for the original (20,000 characters per file, 60,000 per mail). IMAP then fetches up to 10 MB per message
      instead of 256 KB, and Graph reads a message whole up to 10 MB; a larger one becomes a note from its preview.
      Inline images and unsupported formats are skipped with a reason.
    - **Progress.** Before the heavy work on a message, the sync stores its position plus the message id and attempt
      count in `cursor`. A run that dies inside a message (out of memory) is retried once and then skips it, and
      every run stamps `last_attempt_at` first, so the cron's due list puts an integration whose run died last.
    - **Query budget.** D1 allows 1,000 queries per invocation. `runScheduled` opens a budget per invocation
      (`AsyncLocalStorage`, so overlapping crons never share one) and `db()` counts every statement executed in it,
      `waitUntil` enrichment included. Each provider declares `maxQueries`, its worst run counted from the code
      (`integrations/query-cost.ts`), and `syncDueIntegrations` starts a row only when that plus the 3 queries of
      `runSync` still fit in what is left, after a fixed 30-query margin. Admission also keeps a reservation floor
      (the queries spent when the loop began plus each admitted row's declared cost), so the enrichment a finished
      row still has in flight is never mistaken for free budget. A row that does not fit is skipped with a warning, a
      cheaper one after it may still run, and the skipped row stays first in the due list. A provider that cannot be
      loaded is a failed run: it is stamped and its error written. Worst cases: Drive 291, GitHub 247, iCal and Notion 211, IMAP
      312 (including the MIP session a protected mail opens), Microsoft 365 745 (mail 312, chats 180, calendar 212,
      a token refresh for the sync and one per part, and a cursor save); each note a run writes counts 7 more for its
      enrichment. The items a run writes are capped, a note that is gone included, and the Teams day cap holds inside
      one chat: a chat cut short is listed in the Teams cursor's `cut`, which keeps it a candidate whatever its preview
      time says and keeps its mark through the `since` cleanup, until a run reads its last day. `query-cost.test.ts`
      runs each provider at its worst and fails when a count is too low.
    - **MIP.** Protected files (`.pfile` wrappers, encrypted Office, IRM PDFs) and protected mail (`.rpmsg`) are found by
      a pure detector. The `MipDecryptor` Durable Object fronts a Cloudflare Container (`apps/mip`, .NET and the MIP
      File SDK) with no secrets and no public route; each request sends the file as raw bytes with an RMS access token
      in a header that the Worker gets from the workspace's live `m365` sign-in. The container can reach only
      Microsoft hosts (`allowedHosts`), and answers token challenges only from Microsoft sign-in authorities. Any mail in a workspace can therefore be decrypted if that workspace
      has such a sign-in. Without one, or if the container fails, the file is listed as `보호됨 (복호화 불가)` and the
      mail is still captured.
  - **Inbound email.** Cloudflare Email Routing delivers mail to the Worker's `email()` handler.

  Apps, agents, shortcuts, and bookmarklets capture through the REST API. A capture that names a `once.key` gets a note
  id derived from the key, so sending it again finds the first note instead of making a second. `integrations/` ships agent session hooks: they
  recall at session start and capture at session end.
- **Ingest tools.** Enrichment and Ask share one toolkit (`server/tools/toolkit.ts`):
  - **`fetch_page`.** Opens a page through Cloudflare Browser Run (`env.BROWSER.quickAction("markdown")`, no API
    token). It reaches only what the owner's own text names: the note body and its link for enrichment, the owner's
    messages for Ask. A full URL allows only itself. A bare site name ("cloudflare.com") allows that host's pages
    without a query string. Once a run holds an MCP result, only exact URLs remain. Text inside a fetched page or a
    tool result therefore cannot build a URL that carries data out. Local hosts, raw IPs, and URLs with credentials
    are refused. One run opens at most three pages.
  - **MCP servers.** Remote Streamable HTTP servers (GitLab and the like) registered under Settings → 도구, connected
    with `@tanstack/ai-mcp`. A server signs in one of two ways, both AES-GCM encrypted like integration secrets:
    - **Headers**, such as a GitLab fine-grained token.
    - **OAuth**, for servers that only accept a login. The owner presses 로그인. The Worker discovers the
      authorization server and picks a client identity. When the server advertises
      `client_id_metadata_document_supported` and the dashboard runs on https, the client_id is the URL of the
      Client ID Metadata Document at `/api/mcp-oauth/client-metadata` (public, no brain data). Otherwise the Worker
      registers itself with Dynamic Client Registration. Then it sends the browser to the server with PKCE. `/api/mcp-oauth/callback` (owner session required, single-use `state`) trades the
      code for tokens. Ingest and Ask then refresh tokens themselves (`server/tools/mcp-oauth.ts`). Every write
      to the stored login is a compare-and-swap on `oauth_enc`, so two runs refreshing at once cannot erase each
      other, and a run whose tokens went stale adopts the newer ones instead of deleting them. Only the dashboard
      starts a login; an unattended run that cannot refresh fails with a sign-in hint and leaves `oauth_state`
      alone. Servers without tokens are skipped. 다시 로그인 always shows the authorization page again. The
      redirect URI follows the dashboard origin the login started from, so local dev works too.

    Each server exposes
    only the owner's allowlist of tools (new servers start with the tools marked `readOnlyHint`), and it can be
    limited to some workspaces. A server that does not answer is skipped. Two servers whose names give the same tool
    prefix are refused. Managing servers is owner-session only; MCP clients cannot add or read them.
  - **Trust.** Tools follow who wrote the note (`trustOf` in `enrich.ts`). Dashboard captures (`source = "web"`, which
    REST callers cannot claim) get web pages and MCP servers. Notes from agents and tokens get web pages only, so a
    delegated client never acts with the owner's MCP credentials. Notes from integrations, inbound email, and
    reviews get no tools, so a mail footer's unsubscribe link is never opened. In Ask, only the owner's dashboard
    session gets outside tools; MCP `ask` stays brain-only.
  - **Sources.** What a run read lands in `note_sources` (replaced on every run, at most eight). Up to 6,000
    characters of it are embedded with the note, so recall finds a link note by the page's text. The note page shows
    them under 가져온 자료, and MCP `get` lists them.
  - **Budget.** The loop stops after five model turns or 25 seconds, inside the capture path's `waitUntil` window.
    A run cut short stays `pending` and the 15-minute cron retries it; one cron pass enriches for at most five
    minutes. Purging a note from the trash deletes its sources too.
- **Web Push.** The dashboard is a PWA. A cron job sends a VAPID web push when a note's `due_at` arrives.

## Runtime

One Worker serves everything. It is built with TanStack Start and `@cloudflare/vite-plugin`.

| Path | Handler |
| --- | --- |
| `/mcp` | MCP Streamable HTTP (`@modelcontextprotocol/server`). better-auth OAuth access tokens protect it; personal access tokens also work. |
| `/api/integration-oauth/callback` | The owner's Microsoft 365, Google, or GitHub sign-in (an integration's or the account's): the redirect target (owner session required, single-use `oauth_state`). Registered on the Entra app as a public-client redirect URI, on the Google sync client, and on the GitHub App. |
| `/api/mcp-oauth/callback`, `/api/mcp-oauth/client-metadata` | The owner's OAuth login to a remote MCP server: the redirect target (owner session required) and the public CIMD JSON. |
| `/api/auth/*`, `/.well-known/oauth-*` | better-auth: owner sign-in with a password or a passkey, and the OAuth 2.1 provider of `@better-auth/mcp` with Dynamic Client Registration, PKCE, refresh tokens, and Client ID Metadata Documents. The `/consent` page chooses which workspaces a client may access and whether it is read-only. |
| `/api/v1/*` | REST for apps, CLI tools, shortcuts, and bookmarklets. It takes a bearer OAuth access token issued for `/mcp`, with the grant's workspaces and write permission, or a personal access token. |
| everything else | TanStack Start: SSR dashboard and server functions. The better-auth session cookie authenticates them. |
| `scheduled` | Every 15 minutes: enrichment retries, integration sync, reminders. Daily: maintenance. Sunday: Weekly Review. |
| `email` | Inbound email capture, when `BRAIN_INBOUND_EMAIL` is set. |

Heavy dependencies are imported with `import()` only inside the handler that needs them:

- the MCP SDK
- better-auth and its OAuth provider
- the passkey plugin (WebAuthn), in a second better-auth instance that only `/api/auth/passkey/*` and the account page load
- the Anthropic adapter (`ai/llm.ts` loads it on first use)
- the MCP client (`@tanstack/ai-mcp`), imported by `server/tools/mcp-servers.ts` only when a run has an enabled server
- TanStack AI (`domain/ask.ts` with `ask-tools.ts`, `enrich.ts`, and `review.ts` import it; MCP tools, server functions, and
  routes load those three modules with `import()` inside the handler that calls them)
- `@tanstack/ai-persistence` (`routes/api/chat.ts` and `server/ai/ask-persistence.ts`, loaded by `import()` in the route)

A dashboard page load therefore never parses MCP code, and an MCP `recall` never parses TanStack AI.
Client routes are code split automatically.

## Bindings

| Binding | Product | Purpose |
| --- | --- | --- |
| `DB` | D1 | All relational data, queried through Drizzle ORM |
| `VECTORIZE` | Vectorize | 1024-dimension cosine vectors from `@cf/baai/bge-m3`, with a `workspace_id` metadata index |
| `AI` | Workers AI | Embeddings and reranking, Clef mail triage, `toMarkdown` for attachments |
| `BROWSER` | Browser Run | `fetch_page` for ingest and Ask (Quick Actions `markdown`) |
| `MipDecryptor` | Durable Object + Container | MIP decryption (`apps/mip`, `standard-1`, sleeps after 5 minutes). Reached through `ctx.exports`, optional at runtime |
| `APP_ORIGIN`, `OWNER_EMAIL`, `INBOUND_EMAIL` | text | Public origin, the owner's sign-in email, the inbound capture address |
| secrets | | `OWNER_PASSWORD`, `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `ANTHROPIC_API_KEY`, `VAPID_PRIVATE_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_AGENT_CLIENT_ID`, `GOOGLE_AGENT_CLIENT_SECRET`, `GH_APP_CLIENT_ID`, `GH_APP_CLIENT_SECRET` |

OAuth clients, grants, sessions, passkeys, and tokens live in D1 tables owned by better-auth (`server/db/auth-schema.ts`).

`OWNER_PASSWORD` sets the owner's password when the account is created, and again only when its value changes. An HMAC of the last applied value is kept in `settings`, so a password changed on the account page survives deploys, and rotating the secret is the recovery path (`docs/development.md`).

## Data model (D1, Drizzle)

```
workspaces(id, slug UNIQUE, name, kind: personal|work|client|other, status: active|archived, color, created_at)
containers(id, workspace_id → workspaces, kind: project|area|resource, name, description,
           outcome, deadline_at, status: active|archived, version, created_at, updated_at)
notes(id, workspace_id → workspaces, container_id → containers NULL = inbox,
      title, content, kind: note|idea|decision|preference|fact|task|reference|journal|review|output,
      status: canonical|draft|deprecated, tags JSON, source, client,
      summary, highlights JSON, due_at, done_at, pinned,
      enrich_state: pending|done|failed, enrich_attempts, vector_count,
      version, created_at, updated_at, deleted_at NULL = live)
note_versions(id, note_id, version, title, content, tags, status, container_id, pinned | NULL = stored before the column, reason, actor, created_at)
dream_proposals(id, workspace_id → workspaces, key, change JSON: merge|supersede|retag|archive|move, reason, basis JSON, applied JSON | NULL,
                status: pending|applying|applied|reverting|dismissed|reverted|stale, created_at, resolved_at = decision or claim time (for applied, when its last claim began), revert_requested_at) UNIQUE(workspace_id, key)
dream_pairs(low_id, high_id, low_version, high_version, checked_at) PK(low_id, high_id)  — note versions a candidate pair was last looked at
links(source_id, target_id, type: relates_to|supersedes|duplicate_of|part_of|follows, provenance: explicit|inferred,
      weight, carried_from = the merged-away note it was copied from | NULL, created_at) PK(source_id, target_id, type)
access_tokens(id, name, token_hash UNIQUE, workspace_ids JSON | NULL = all, default_workspace_id,
              created_at, last_used_at, revoked_at)
integrations(id, provider: notion|ical|imap|m365|google|github, name, workspace_id, container_id, secret_enc (AES-GCM; "" for an m365 or google
             row that never signed in, and for every github row), config JSON (imap and m365 carry `mail`: the MailPolicy; m365 also carries `chat`: the Teams chat triage policy; google carries `sources`, the Drive selectors; github carries `scope`),
             cursor JSON (m365: `mail` and `chat`, one per source; google: the DriveCursor, `import`, `sweep`, then `changes`; github: `issues` and `discussions`, one mark per search),
             status: active|error|paused|signin, last_synced_at, last_attempt_at, last_error, oauth_state UNIQUE,
             created_at)
account_connections(provider: github PK, account, secret_enc (AES-GCM; "" until a sign-in starts), status: active|signin,
                    last_error, oauth_state UNIQUE, created_at)
integration_items(integration_id, external_id, note_id, version, locator JSON, checked_at, gone_at, source_deprecated)
                  PK(integration_id, external_id), INDEX(note_id)
push_subscriptions(id, endpoint UNIQUE, p256dh, auth, created_at, last_ok_at, fail_count)
mcp_servers(id, name, url, auth_kind: headers|oauth, headers_enc (AES-GCM JSON), oauth_enc (AES-GCM JSON),
            oauth_state UNIQUE, allowed_tools JSON, workspace_ids JSON | NULL = all,
            enabled, last_error, last_checked_at, created_at)
note_sources(note_id, ref, via: web|mcp, url, title, content, fetched_at) PK(note_id, ref)
events(id, note_id, workspace_id, actor, action, detail JSON, created_at) — feeds history and undo
ask_threads(id UNIQUE, title, created_at, updated_at)
ask_messages(thread_id → ask_threads ON DELETE cascade, seq, message JSON) PK(thread_id, seq)
```

## Core types

```ts
/** Who is calling and what they may touch. Parsed once at the boundary and trusted everywhere after. */
interface Access {
  readonly actor: string            // "owner", "mcp:<client>", "api:<client>", "token:<name>"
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
3. Query the notes with Drizzle ORM for matching keyword tokens, in the same workspaces.
4. Fuse the two lists with RRF.
5. Load the rows and drop deleted or out-of-scope ones.
6. Boost by status and recency, then optionally rerank with `bge-reranker-base`.

If Vectorize fails, the keyword arm still answers.

## Source layout (apps/web/src)

| Path | Owns |
| --- | --- |
| `server.ts` | Worker entry: routes auth, MCP, REST, Start; `scheduled`; `email`; the `MipDecryptor` class |
| `server/db/` | Drizzle schema and client. Drizzle Kit generates `apps/web/migrations` |
| `server/domain/` | Business logic. Every exported function takes `Access` first. No HTTP, no MCP. |
| `server/views.ts` | JSON views of domain results, shared by MCP `structuredContent` and REST |
| `shared/` | Dependency-free code for server and client: enums, Seoul time, the note and mention links a body or question holds |
| `server/ai/` | Workers AI embeddings and reranking; Anthropic models via TanStack AI; the Ask transcript store over D1 (`ask-persistence.ts`) |
| `server/lib/` | Crypto, ids, the session check for server routes |
| `server/fns/` | TanStack Start server functions. Each uses the `ownerOnly` middleware, then calls the domain layer |
| `server/auth/` | better-auth setup, owner account, MCP grants and consent, the `/mcp` guard |
| `server/mcp/`, `server/rest/` | MCP tools (with a parity test against server functions), REST API |
| `server/tools/` | Ingest and Ask tools: Browser Run `fetch_page`, MCP server registry and clients, note sources |
| `server/integrations/`, `server/push/`, `server/jobs/` | Notion, iCal, IMAP, Microsoft 365, Google Drive, GitHub, inbound email; the shared mail pipeline in `integrations/mail/`; Web Push; cron |
| `routes/` | Dashboard. `_app.tsx` is the signed-in layout; `login.tsx` is public |
| `components/ui/` | shadcn/ui primitives |
