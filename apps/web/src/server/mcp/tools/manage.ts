import { z } from "zod";
import { INTEGRATION_PROVIDERS } from "../../db/schema.ts";
import { settingsPatchShape } from "../../integrations/settings-table.ts";
import type { TriageSettings } from "../../integrations/decision.ts";
import { createToken, listTokens, revokeToken } from "../../domain/tokens.ts";
import { brainImportSchema, EXPORT_FORMAT, exportBrain, importBrain, type BrainExport } from "../../domain/transfer.ts";
import { iso } from "../../views.ts";
import type { ToolContext } from "./shared.ts";

const EXPORT_CHARS = 150_000;

export function registerManageTools({ access, tool }: ToolContext): void {

  tool(
    "list_tokens",
    {
      title: "List access tokens",
      description: "List the personal access tokens agents and scripts use to reach this brain: name, workspace scope, last use, and whether revoked. Owner-only. Token secrets are never shown after creation.",
      input: z.object({}),
      manage: true,
      when: access.actor === "owner",
    },
    async () => {
      const rows = await listTokens(access);
      const lines = rows.map((t) => `[${t.id}] ${t.name} — ${t.workspaceIds ? t.workspaceIds.join(", ") : "all workspaces"} · default ${t.defaultWorkspaceId} · last used ${iso(t.lastUsedAt) ?? "never"}${t.revokedAt ? " · revoked" : ""}`);
      return { text: lines.length ? lines.join("\n") : "No access tokens.", data: { tokens: rows.map((t) => ({ id: t.id, name: t.name, workspaceIds: t.workspaceIds, defaultWorkspaceId: t.defaultWorkspaceId, lastUsed: iso(t.lastUsedAt), revoked: t.revokedAt !== null })) } };
    },
  );

  tool(
    "create_token",
    {
      title: "Create an access token",
      description:
        "Create a personal access token for another agent, script, or shortcut. Owner-only. The secret is returned once in this result and cannot be read again, so hand it to the user or the target system immediately and never store it in a note. Scope it to the workspaces it needs; omit workspaces for access to every workspace, including future ones.",
      input: z.object({
        name: z.string().min(1).max(80),
        workspaces: z.array(z.string()).optional().describe("Workspace slugs or ids the token may use. Omit for all workspaces."),
        default_workspace: z.string().optional().describe("Workspace slug or id for writes that name none. Defaults to the first listed workspace, or Personal."),
      }),
      manage: true,
      write: true,
      when: access.actor === "owner",
    },
    async (a) => {
      const { token, plaintext } = await createToken(access, { name: a.name, workspaces: a.workspaces ?? null, defaultWorkspace: a.default_workspace });
      return { text: `Created token [${token.id}] "${token.name}". Secret (shown once): ${plaintext}`, data: { id: token.id, name: token.name, secret: plaintext } };
    },
  );

  tool(
    "revoke_token",
    {
      title: "Revoke an access token",
      description: "Revoke an access token so it stops working immediately. Owner-only. Find the id with list_tokens. Revocation cannot be undone; create a new token instead.",
      input: z.object({ id: z.string() }),
      manage: true,
      write: true,
      destructive: true,
      idempotent: true,
      when: access.actor === "owner",
    },
    async (a) => {
      await revokeToken(access, a.id);
      return { text: `Revoked token [${a.id}].`, data: { id: a.id } };
    },
  );

  tool(
    "list_integrations",
    {
      title: "List integrations",
      description: "List connected external sources (Notion, iCal feeds, IMAP mailboxes, Google Drive, GitHub, and Microsoft 365 sign-ins that mirror Outlook mail, Teams chats, and calendar events) that mirror into notes: provider, target workspace, status, last sync, and last error. Owner-only. Credentials are never returned.",
      input: z.object({}),
      manage: true,
    },
    async () => {
      const { listIntegrations } = await import("../../integrations/service.ts");
      const rows = await listIntegrations(access);
      const lines = rows.map((i) => `[${i.id}] ${i.name} — ${i.provider} · ${i.workspaceId} · ${i.status}${i.lastSyncedAt ? ` · synced ${iso(i.lastSyncedAt)}` : " · never synced"}${i.lastError ? ` · error: ${i.lastError}` : ""}`);
      return { text: lines.length ? lines.join("\n") : "No integrations.", data: { integrations: rows.map((i) => ({ id: i.id, name: i.name, provider: i.provider, workspaceId: i.workspaceId, containerId: i.containerId, status: i.status, lastSynced: iso(i.lastSyncedAt), lastError: i.lastError, mail: i.mail, chat: i.chat, drive: i.drive, github: i.github })) } };
    },
  );

  tool(
    "list_github_owners",
    {
      title: "List GitHub owners",
      description:
        "List the GitHub owners a github integration can mirror, as the account signed in under 설정 → 계정 sees them: the account itself and its organizations, each with whether the GitHub App is installed there (all or selected repositories, suspended, or none, which leaves only public repositories). Owner-only. Use an owner's login in config.scope.repos of create_integration, or in github.repos of update_integration.",
      input: z.object({}),
      manage: true,
    },
    async () => {
      const { listGithubOwners } = await import("../../integrations/github-owners.ts");
      const result = await listGithubOwners(access);
      if (!result.signedIn) return { text: result.reason, data: { ...result } };
      const lines = result.owners.map((o) => `${o.login} — ${o.kind} · app installed: ${o.installed}`);
      if (result.installUrl) lines.push(`Install the app on another account: ${result.installUrl}`);
      return { text: lines.join("\n"), data: { ...result } };
    },
  );

  tool(
    "create_integration",
    {
      title: "Connect an integration",
      description:
        "Connect an external source that mirrors into notes of one workspace: notion (secret = integration token), ical (secret = the feed URL), imap (secret = the mailbox password; config needs host, port, username), google (Google Drive: files shared with the owner, chosen folders, or shared drives become reference notes that each sync keeps current; no secret, config.sources lists selectors, each {kind: shared} or {kind: folder or drive, id}, default shared; the row starts as signin and the owner presses 로그인 in the dashboard), github (GitHub issues, pull requests with their reviews, and discussions become one reference note each, kept current; config.scope is {involvement: mine or all, repos: [owner or owner/name]}, and repos is required: at least one owner (list_github_owners shows them) or repository, so one workspace never collects another's; involvement defaults to mine, what involves the account; no secret and no sign-in of its own: the owner signs in to GitHub once under 설정 → 계정 and every workspace's github row reads through it, showing signin until then), or m365 (Microsoft 365: one sign-in mirrors Outlook mail, Teams chats (one note per chat per day), and calendar events; no secret, config needs tenantId and clientId; the row starts as signin and the owner presses 로그인 in the dashboard). Owner-only. The credential is passed in this tool call's arguments, so it appears in the conversation transcript; only call this when the user has chosen to hand it over. The credential is validated against the live service before saving. Run sync_integration afterward for a first import (m365 and google: after the owner signs in; github: once the owner is signed in under 설정 → 계정).",
      input: z.object({
        provider: z.enum(INTEGRATION_PROVIDERS),
        name: z.string().trim().max(80).default("").describe("Display name; empty uses the account label."),
        workspace: z.string().min(1).describe("Workspace slug or id that receives the notes."),
        container: z.string().nullable().optional().describe("Container id or name in that workspace; omit for the Inbox."),
        secret: z.string().max(4000).default("").describe("The credential. Leave empty for m365, google, and github, which sign in through the owner's browser."),
        config: z.record(z.string(), z.unknown()).default({}).describe("Non-secret settings, such as imap host, port, username, m365 tenantId and clientId, google sources, or github scope."),
      }),
      manage: true,
      write: true,
    },
    async (a) => {
      const { createIntegration } = await import("../../integrations/service.ts");
      const i = await createIntegration(access, a);
      return { text: `Connected ${i.provider} "${i.name}" [${i.id}]. Call sync_integration to import now.`, data: { id: i.id, provider: i.provider, name: i.name } };
    },
  );

  tool(
    "update_integration",
    {
      title: "Rename an integration or change its mail or chat triage",
      description:
        "Change an integration's display name and, for imap and m365 rows, its mail policy, and for m365 rows, its Teams chat policy. Owner-only. Only the fields you pass change. triage.mode is heuristic (skip mail that looks automated) or model (a Cloudflare Clef decision model decides, with triage.model clef-flash, clef, or clef-2; triage.instructions says in the owner's words what is worth keeping; a mail is kept when the model's probability reaches triage.threshold, 0 to 1). attachments turns reading attachments into the note on or off. chat.triage takes the same fields for an m365 integration's Teams chats, with mode model (the default: the decision model skips days that hold only small talk; a day is kept when its probability reaches triage.threshold), heuristic (skip days that only bots or apps wrote), or all (keep every day that has a message). A day is judged once, when its note would be created. drive.sources replaces a google row's selectors. github replaces a github row's scope. list_integrations shows the current policies.",
      input: z.object({ id: z.string(), name: z.string().trim().min(1).max(80).optional() }).extend(settingsPatchShape),
      manage: true,
      write: true,
      idempotent: true,
    },
    async (a) => {
      const { updateIntegration } = await import("../../integrations/service.ts");
      const { id, ...patch } = a;
      const i = await updateIntegration(access, id, patch);
      const modelNote = (t: TriageSettings) => (t.mode === "model" ? ` (${t.model}, threshold ${t.threshold})` : "");
      const policy = [
        i.mail ? ` · triage ${i.mail.triage.mode}${modelNote(i.mail.triage)} · attachments ${i.mail.attachments ? "on" : "off"}` : "",
        i.chat ? ` · chat triage ${i.chat.triage.mode}${modelNote(i.chat.triage)}` : "",
      ].join("");
      return { text: `Updated ${i.provider} "${i.name}" [${i.id}]${policy}.`, data: { id: i.id, name: i.name, mail: i.mail, chat: i.chat, drive: i.drive, github: i.github } };
    },
  );

  tool(
    "sync_integration",
    {
      title: "Sync an integration now",
      description: "Run one bounded sync of an integration immediately instead of waiting for the schedule. Owner-only. Returns how many notes were created, updated, and removed, or the provider's error. Call again if a large source is not fully imported yet.",
      input: z.object({ id: z.string() }),
      manage: true,
      write: true,
      idempotent: true,
    },
    async (a) => {
      const { syncIntegration } = await import("../../integrations/service.ts");
      const r = await syncIntegration(access, a.id);
      return {
        text: r.error ? `Sync failed: ${r.error}` : `Synced: ${r.created} created, ${r.updated} updated, ${r.removed} removed.`,
        data: { ...r },
      };
    },
  );

  tool(
    "set_integration_paused",
    {
      title: "Pause or resume an integration",
      description: "Pause an integration so scheduled syncs skip it, or resume it (paused false). Owner-only. Use it to stop a noisy or failing source without deleting its mapping.",
      input: z.object({ id: z.string(), paused: z.boolean() }),
      manage: true,
      write: true,
      idempotent: true,
    },
    async (a) => {
      const { setIntegrationPaused } = await import("../../integrations/service.ts");
      await setIntegrationPaused(access, a.id, a.paused);
      return { text: `Integration [${a.id}] ${a.paused ? "paused" : "resumed"}.`, data: { id: a.id, paused: a.paused } };
    },
  );

  tool(
    "delete_integration",
    {
      title: "Delete an integration",
      description: "Disconnect an integration and forget its item mappings. Owner-only. Notes it already mirrored stay. Use only when the user asks; to stop temporarily use set_integration_paused.",
      input: z.object({ id: z.string() }),
      manage: true,
      write: true,
      destructive: true,
      idempotent: true,
    },
    async (a) => {
      const { deleteIntegration } = await import("../../integrations/service.ts");
      await deleteIntegration(access, a.id);
      return { text: `Deleted integration [${a.id}]. Its mirrored notes remain.`, data: { id: a.id } };
    },
  );

  tool(
    "get_inbound_email",
    {
      title: "Inbound email settings",
      description:
        "Show the address that turns emailed messages into notes and, per workspace, which senders it accepts (exact addresses or @domains) and the container their notes land in. A sender's mail goes to the workspace that lists it; an exact address beats an @domain. An archived workspace keeps its entries and refuses their mail. Mail from a sender no workspace lists is rejected. Omit workspace to see every workspace that accepts mail. Owner-only.",
      input: z.object({ workspace: z.string().optional().describe("Workspace slug or id.") }),
      manage: true,
    },
    async (a) => {
      const { env } = await import("cloudflare:workers");
      const { getInboundSettings, listInboundRoutes } = await import("../../integrations/settings.ts");
      const routes = a.workspace ? [await getInboundSettings(access, a.workspace)] : await listInboundRoutes(access);
      const lines = routes.map((r) => `${r.workspaceId} / ${r.containerId ?? "Inbox"}${r.archived ? " (archived: takes no mail)" : ""}: ${r.allow.join(", ") || "(none)"}`);
      return {
        text: [`address: ${env.INBOUND_EMAIL ?? "(not configured)"}`, ...(lines.length ? lines : ["no workspace accepts mail; all mail is rejected"])].join("\n"),
        data: { address: env.INBOUND_EMAIL ?? null, routes },
      };
    },
  );

  tool(
    "set_inbound_email",
    {
      title: "Set inbound email settings",
      description:
        "Replace one workspace's inbound-email allowlist and container. Owner-only. allow is the full new list of sender addresses or @domains for that workspace (empty stops it accepting mail). An entry already listed by another workspace is refused. container is where its mailed notes land; omit it for the Inbox. Read the current values with get_inbound_email first.",
      input: z.object({
        workspace: z.string().min(1).describe("Workspace slug or id."),
        allow: z.array(z.string()).max(50),
        container: z.string().optional().describe("Container id or name inside that workspace."),
      }),
      manage: true,
      write: true,
      idempotent: true,
    },
    async (a) => {
      const { saveInboundSettings } = await import("../../integrations/settings.ts");
      const s = await saveInboundSettings(access, a);
      return { text: `Saved. ${s.allow.length} allowed sender(s) for ${s.workspaceId}; notes land in ${s.containerId ?? "Inbox"}.`, data: s };
    },
  );

  tool(
    "export_brain",
    {
      title: "Export the brain",
      description:
        "Export notes as portable JSON. Owner-only. With no arguments it returns a summary (counts per workspace) so you can plan. With json true it returns a bounded chunk of the full export document: page through it with offset until next_offset is absent, then feed each chunk to import_brain in order. Narrow with workspace to export one workspace. Chunk 0 carries workspaces and containers; the last chunk carries links.",
      input: z.object({
        workspace: z.string().optional().describe("Workspace slug or id. Omit for every workspace."),
        json: z.boolean().default(false).describe("Return JSON chunk(s) instead of the summary."),
        offset: z.number().int().min(0).default(0).describe("Note offset of the chunk."),
      }),
      manage: true,
    },
    async (a) => {
      const all = await exportBrain(access, { workspace: a.workspace });
      const { workspaces: ws, containers: cs, notes: ns, links: ls } = all;
      if (!a.json) {
        const lines = ws.map((w) => `${w.slug}: ${ns.filter((n) => n.workspaceId === w.id).length} notes, ${cs.filter((c) => c.workspaceId === w.id).length} containers`);
        return {
          text: [`${ws.length} workspaces, ${cs.length} containers, ${ns.length} notes, ${ls.length} links.`, ...lines, "Call again with json true to read the data in chunks."].join("\n"),
          data: { workspaces: ws.length, containers: cs.length, notes: ns.length, links: ls.length },
        };
      }
      let end = a.offset;
      let size = 0;
      while (end < ns.length && (end === a.offset || size + JSON.stringify(ns[end]).length <= EXPORT_CHARS)) size += JSON.stringify(ns[end++]).length;
      const last = end >= ns.length;
      const doc: BrainExport = {
        format: EXPORT_FORMAT,
        exportedAt: all.exportedAt,
        workspaces: a.offset === 0 ? ws : [],
        containers: a.offset === 0 ? cs : [],
        notes: ns.slice(a.offset, end),
        links: last ? ls : [],
      };
      return {
        text: `${JSON.stringify(doc)}\n${last ? "(final chunk)" : `(more: call again with offset ${end})`}`,
        data: { notes: doc.notes.length, final: last, ...(last ? {} : { next_offset: end }) },
      };
    },
  );

  tool(
    "import_brain",
    {
      title: "Import an export",
      description:
        "Import a document produced by export_brain (or the dashboard's export file). Owner-only. Rows whose id already exists are kept untouched, so re-running is safe; imported notes are queued for enrichment. For a chunked export send the chunks in order, workspaces and containers first, links last. Pass the chunk object as is.",
      input: brainImportSchema,
      manage: true,
      write: true,
      idempotent: true,
    },
    async (a) => {
      const r = await importBrain(access, a);
      return { text: `Imported ${r.workspaces} workspaces, ${r.containers} containers, ${r.notes} notes, ${r.links} links (existing rows skipped).`, data: { ...r } };
    },
  );
}
