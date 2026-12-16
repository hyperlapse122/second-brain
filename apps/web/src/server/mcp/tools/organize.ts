import { z } from "zod";
import { CONTAINER_KINDS, LIFECYCLE_STATUSES, WORKSPACE_COLORS, WORKSPACE_KINDS } from "../../../shared/enums.ts";
import { requireIsoDate } from "../../domain/dates.ts";
import { createContainer, createWorkspace, getContainer, listContainers, listWorkspaces, updateContainer, updateWorkspace } from "../../domain/organize.ts";
import { iso, oneLine } from "../../views.ts";
import { due, workspace, type ToolContext } from "./shared.ts";

const color = z.enum(WORKSPACE_COLORS);
const lifecycle = z.enum(LIFECYCLE_STATUSES);

export function registerOrganizeTools({ access, tool }: ToolContext): void {
  tool(
    "list_workspaces",
    {
      title: "List workspaces",
      description:
        "List the workspaces (hard scopes such as Personal, a company, or a client) this connection may access, with note counts. Call this once at the start of a session to learn the valid workspace slugs and which one is the default for new memories. A workspace you cannot see is outside your access; never guess its slug.",
      input: z.object({}),
    },
    async () => {
      const rows = await listWorkspaces(access);
      const lines = rows.map(
        (w) =>
          `${w.slug}${w.id === access.defaultWorkspaceId ? " (default)" : ""} [${w.id}] — ${w.name} · ${w.kind}${w.status === "archived" ? " · archived" : ""} · ${w.noteCount} notes, ${w.inboxCount} in inbox`,
      );
      return {
        text: lines.length ? lines.join("\n") : "No workspaces are accessible to this connection.",
        data: { default: access.defaultWorkspaceId, workspaces: rows.map((w) => ({ id: w.id, slug: w.slug, name: w.name, kind: w.kind, color: w.color, description: w.description, status: w.status, notes: w.noteCount, inbox: w.inboxCount })) },
      };
    },
  );

  tool(
    "create_workspace",
    {
      title: "Create a workspace",
      description:
        "Create a workspace, a hard scope that keeps one area of life or work (a company, a client, Personal) apart from the others. Owner-only. Create one only when the user asks for a new isolated scope; for organizing within a scope use create_container. The slug (lowercase letters, digits, dashes) is permanent in URLs and tool arguments.",
      input: z.object({
        slug: z.string().min(1).max(40).describe("Lowercase letters, digits, and dashes, such as acme-corp."),
        name: z.string().trim().min(1).max(80),
        kind: z.enum(WORKSPACE_KINDS),
        color: color.optional(),
        description: z.string().max(500).optional(),
      }),
      manage: true,
      write: true,
    },
    async (a) => {
      const w = await createWorkspace(access, a);
      return { text: `Created workspace ${w.slug} [${w.id}].`, data: { id: w.id, slug: w.slug } };
    },
  );

  tool(
    "update_workspace",
    {
      title: "Update or archive a workspace",
      description:
        "Rename a workspace, change its kind, color, or description, or archive it (status archived) or reactivate it (status active). Owner-only. Archiving hides it from default writes but keeps every note. Find ids with list_workspaces.",
      input: z.object({
        id: z.string().describe("Workspace id (not the slug)."),
        name: z.string().trim().min(1).max(80).optional(),
        kind: z.enum(WORKSPACE_KINDS).optional(),
        color: color.optional(),
        description: z.string().max(500).optional(),
        status: lifecycle.optional(),
      }),
      manage: true,
      write: true,
      idempotent: true,
    },
    async ({ id, ...patch }) => {
      const w = await updateWorkspace(access, id, patch);
      return { text: `Updated workspace ${w.slug} [${w.id}]${w.status === "archived" ? " (archived)" : ""}.`, data: { id: w.id, slug: w.slug, status: w.status } };
    },
  );

  tool(
    "list_containers",
    {
      title: "List containers (PARA)",
      description:
        "List PARA containers: projects (outcomes with a deadline), areas (ongoing responsibilities), and resources (topics of interest). Archived ones are hidden unless status is 'archived' or 'all'. Call before remember or move to file a memory under an existing container instead of creating a duplicate.",
      input: z.object({
        workspace,
        kind: z.enum(CONTAINER_KINDS).optional().describe("project, area, or resource"),
        status: z.enum([...LIFECYCLE_STATUSES, "all"]).default("active"),
      }),
      alwaysLoad: true,
    },
    async (a) => {
      const rows = await listContainers(access, { workspace: a.workspace, kind: a.kind, status: a.status === "all" ? undefined : a.status });
      const spaces = new Map((await listWorkspaces(access)).map((w) => [w.id, w.slug]));
      const lines = rows.map(
        (c) =>
          `[${c.id}] ${c.name} — ${spaces.get(c.workspaceId) ?? c.workspaceId} · ${c.kind}${c.status === "archived" ? " · archived" : ""} · ${c.noteCount} notes${c.deadlineAt ? ` · deadline ${iso(c.deadlineAt)}` : ""}${c.outcome ? `\n    outcome: ${oneLine(c.outcome, 160)}` : ""}`,
      );
      return {
        text: lines.length ? lines.join("\n") : "No containers match. Notes without a container live in the workspace Inbox.",
        data: { containers: rows.map((c) => ({ id: c.id, name: c.name, workspace: spaces.get(c.workspaceId) ?? c.workspaceId, kind: c.kind, status: c.status, notes: c.noteCount, deadline: iso(c.deadlineAt) })) },
      };
    },
  );

  tool(
    "get_container",
    {
      title: "Get a container",
      description: "Read one PARA container by id with its full description, outcome, deadline, and status. Use it when a list_containers line is not enough. To see its notes call list_recent with container set to the id.",
      input: z.object({ id: z.string() }),
    },
    async (a) => {
      const c = await getContainer(access, a.id);
      const text = [
        `[${c.id}] ${c.name} — ${c.kind}${c.status === "archived" ? " · archived" : ""}${c.deadlineAt ? ` · deadline ${iso(c.deadlineAt)}` : ""}`,
        c.outcome ? `outcome: ${c.outcome}` : "",
        c.description ? `description: ${c.description}` : "",
      ].filter(Boolean).join("\n");
      return { text, data: { id: c.id, name: c.name, kind: c.kind, status: c.status, description: c.description, outcome: c.outcome, deadline: iso(c.deadlineAt) } };
    },
  );

  tool(
    "create_container",
    {
      title: "Create a container",
      description:
        "Create a PARA container in a workspace: a project (has an outcome that finishes it, optionally a deadline), an area (ongoing, no end), or a resource (reference topic). Create one only when the user is starting real work or a durable topic, after list_containers shows none fits.",
      input: z.object({
        name: z.string().min(1).max(120),
        kind: z.enum(CONTAINER_KINDS),
        workspace,
        description: z.string().optional(),
        outcome: z.string().optional().describe("Projects: the result that means it is finished."),
        deadline: due.optional(),
      }),
      write: true,
    },
    async (a) => {
      const row = await createContainer(access, {
        workspace: a.workspace,
        kind: a.kind,
        name: a.name,
        description: a.description,
        outcome: a.outcome,
        deadlineAt: a.deadline ? requireIsoDate(a.deadline) : null,
      });
      return { text: `Created ${row.kind} "${row.name}" [${row.id}].`, data: { id: row.id, name: row.name, kind: row.kind } };
    },
  );

  tool(
    "update_container",
    {
      title: "Update, archive, or restore a container",
      description:
        "Edit a container's name, description, outcome, deadline (null clears it), or kind, or archive it (status archived) when the project is finished or the topic is dead, or restore it (status active). Archiving keeps its notes. Use it during a weekly review to retire finished projects.",
      input: z.object({
        id: z.string(),
        name: z.string().trim().min(1).max(120).optional(),
        kind: z.enum(CONTAINER_KINDS).optional(),
        description: z.string().max(2000).optional(),
        outcome: z.string().max(2000).optional(),
        deadline: z.string().nullable().optional().describe("ISO 8601 date or date-time; null clears the deadline."),
        status: lifecycle.optional(),
      }),
      write: true,
      idempotent: true,
    },
    async ({ id, deadline, ...rest }) => {
      const c = await updateContainer(access, id, { ...rest, ...(deadline === undefined ? {} : { deadlineAt: deadline === null ? null : requireIsoDate(deadline) }) });
      return { text: `Updated ${c.kind} "${c.name}" [${c.id}]${c.status === "archived" ? " (archived)" : ""}.`, data: { id: c.id, name: c.name, kind: c.kind, status: c.status } };
    },
  );
}
