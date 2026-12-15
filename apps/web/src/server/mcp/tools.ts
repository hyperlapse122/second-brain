import type { McpServer } from "@modelcontextprotocol/server";
import type { Access } from "../domain/access.ts";
import { registerDreamTools } from "./tools/dreams.ts";
import { registerManageTools } from "./tools/manage.ts";
import { registerNoteTools } from "./tools/notes.ts";
import { registerOrganizeTools } from "./tools/organize.ts";
import { registerOverviewTools } from "./tools/overview.ts";
import { createToolContext } from "./tools/shared.ts";

export function registerTools(server: McpServer, access: Access): void {
  const ctx = createToolContext(server, access);
  registerOrganizeTools(ctx);
  registerNoteTools(ctx);
  registerOverviewTools(ctx);
  registerDreamTools(ctx);
  registerManageTools(ctx);
}
