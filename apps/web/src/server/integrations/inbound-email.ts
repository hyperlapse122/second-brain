import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrationItems } from "../db/schema.ts";
import { ownerAccess } from "../domain/access.ts";
import { captureNote } from "../domain/notes.ts";
import { routeMail } from "./mail-auth.ts";
import { mailToNote } from "./mail-note.ts";
import { listInboundRoutes } from "./settings.ts";

const MAX_RAW_BYTES = 5_000_000;
const LEDGER = "inbound-email";

export async function receiveEmail(message: ForwardableEmailMessage): Promise<void> {
  if (message.rawSize > MAX_RAW_BYTES) return message.setReject("Message too large");
  const access = ownerAccess("system", "email");
  const routes = await listInboundRoutes(access);
  if (!routes.some((r) => !r.archived)) return message.setReject("Sender not allowed");

  const { default: PostalMime } = await import("postal-mime");
  const parsed = await PostalMime.parse(await new Response(message.raw).arrayBuffer());
  const mail = mailToNote(parsed);
  const decision = routeMail(parsed.headers, mail.from, routes);
  if ("reject" in decision) return message.setReject(decision.reject);
  const { route } = decision;

  const externalId = mail.messageId ?? `${mail.from}|${mail.title}|${mail.sentAt}`;
  const seen = await db()
    .select()
    .from(integrationItems)
    .where(and(eq(integrationItems.integrationId, LEDGER), eq(integrationItems.externalId, externalId)))
    .get();
  if (seen) return;

  const note = await captureNote(access, {
    title: mail.title,
    content: mail.content,
    workspace: route.workspaceId,
    container: route.containerId ?? undefined,
    source: "email",
    tags: ["email"],
    createdAt: mail.sentAt && mail.sentAt <= Date.now() ? mail.sentAt : undefined,
  });
  await db().insert(integrationItems).values({ integrationId: LEDGER, externalId, noteId: note.id, version: "1" }).onConflictDoNothing();
}
