import { inArray } from "drizzle-orm";
import { db } from "../db/client.ts";
import { workspaces } from "../db/schema.ts";
import type { WorkspaceGrant } from "./access.ts";
import { invalid } from "./errors.ts";

export async function validateWorkspaceGrant(grant: WorkspaceGrant): Promise<WorkspaceGrant> {
  const scope = grant.workspaceIds === null ? null : [...new Set(grant.workspaceIds)];
  if (scope && scope.length === 0) throw invalid("워크스페이스를 하나 이상 고르거나 모두 허용해 주세요.");
  if (scope && !scope.includes(grant.defaultWorkspaceId)) throw invalid("기본 워크스페이스는 허용한 워크스페이스 중에서 골라 주세요.");
  const ids = scope ?? [grant.defaultWorkspaceId];
  const known = await db().select({ id: workspaces.id }).from(workspaces).where(inArray(workspaces.id, ids));
  if (known.length !== ids.length) throw invalid("고른 워크스페이스 중 없어진 것이 있어요. 새로고침해 주세요.");
  return { workspaceIds: scope, defaultWorkspaceId: grant.defaultWorkspaceId };
}
