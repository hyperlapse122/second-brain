import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { signedOAuthQuery } from "@/lib/auth-client";
import { db } from "../db/client.ts";
import { oauthClient } from "../db/schema.ts";
import { listAccessibleWorkspaces, ownerAccess } from "../domain/access.ts";
import { DomainError } from "../domain/errors.ts";
import { SCOPE_WRITE } from "./constants.ts";
import { clientLabel, saveGrant } from "./grants.ts";

export interface ConsentWorkspace {
  id: string;
  slug: string;
  name: string;
  kind: string;
  archived: boolean;
}

export type ConsentRequest =
  | { kind: "signin" }
  | { kind: "invalid" }
  | {
      kind: "ask";
      clientName: string;
      publisher: string | null;
      redirectHost: string;
      redirectIsLoopback: boolean;
      wantsWrite: boolean;
      workspaces: ConsentWorkspace[];
    };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

async function owner() {
  const { getOwnerSession } = await import("./session.ts");
  return getOwnerSession(getRequest().headers);
}

async function verified(query: string): Promise<URLSearchParams | null> {
  const signed = signedOAuthQuery(query);
  if (!signed) return null;
  const [{ verifyOAuthQueryParams }, { getAuth }] = await Promise.all([import("@better-auth/oauth-provider"), import("./auth.ts")]);
  const { secret } = await getAuth().$context;
  return (await verifyOAuthQueryParams(signed, secret)) ? new URLSearchParams(signed) : null;
}

const queryInput = z.object({ query: z.string().max(8192) });

export const getConsentRequest = createServerFn({ method: "GET" })
  .validator(queryInput)
  .handler(async ({ data }): Promise<ConsentRequest> => {
    if (!(await owner())) return { kind: "signin" };
    const params = await verified(data.query);
    const clientId = params?.get("client_id");
    if (!params || !clientId) return { kind: "invalid" };
    const client = await db().select().from(oauthClient).where(eq(oauthClient.clientId, clientId)).get();
    if (!client || client.disabled) return { kind: "invalid" };

    let redirect: URL | null = null;
    try {
      redirect = new URL(params.get("redirect_uri") ?? "");
    } catch {
      return { kind: "invalid" };
    }
    const requested = (params.get("scope") ?? "").split(" ").filter(Boolean);
    const rows = await listAccessibleWorkspaces(ownerAccess("web"));
    return {
      kind: "ask",
      clientName: clientLabel(client.name) || "이름 없는 앱",
      publisher: client.clientDiscoveryId ? new URL(clientId).host : null,
      redirectHost: redirect.host || redirect.protocol,
      redirectIsLoopback: LOOPBACK.has(redirect.hostname),
      // A request without `scope` falls back to the client's registered scopes, which include write.
      wantsWrite: requested.length === 0 || requested.includes(SCOPE_WRITE),
      workspaces: rows.map((w) => ({ id: w.id, slug: w.slug, name: w.name, kind: w.kind, archived: w.status === "archived" })),
    };
  });

const decision = z.discriminatedUnion("accept", [
  z.object({ query: z.string().max(8192), accept: z.literal(false) }),
  z.object({
    query: z.string().max(8192),
    accept: z.literal(true),
    workspaceIds: z.array(z.string()).nullable(),
    defaultWorkspaceId: z.string().min(1),
    write: z.boolean(),
  }),
]);

export type ConsentResult = { ok: true; redirectTo: string } | { ok: false; message: string };

export const decideConsent = createServerFn({ method: "POST" })
  .validator(decision)
  .handler(async ({ data }): Promise<ConsentResult> => {
    const session = await owner();
    if (!session) return { ok: false, message: "다시 로그인해 주세요." };
    const params = await verified(data.query);
    const clientId = params?.get("client_id");
    if (!params || !clientId) return { ok: false, message: "이 연결 요청은 만료되었어요. 에이전트에서 다시 시작해 주세요." };

    let scope: string | undefined;
    if (data.accept) {
      const client = await db().select({ name: oauthClient.name }).from(oauthClient).where(eq(oauthClient.clientId, clientId)).get();
      try {
        await saveGrant({
          userId: session.user.id,
          clientId,
          clientName: client?.name ?? "",
          workspaceIds: data.workspaceIds,
          defaultWorkspaceId: data.defaultWorkspaceId,
          canWrite: data.write,
        });
      } catch (error) {
        if (error instanceof DomainError) return { ok: false, message: error.message };
        throw error;
      }
      // better-auth accepts only a subset of what was asked.
      const requested = (params.get("scope") ?? "").split(" ").filter(Boolean);
      if (requested.length > 0 && !data.write) scope = requested.filter((s) => s !== SCOPE_WRITE).join(" ");
    }

    const { getAuth } = await import("./auth.ts");
    try {
      const result = await getAuth().api.oauth2Consent({
        headers: getRequest().headers,
        body: { accept: data.accept, scope, oauth_query: signedOAuthQuery(data.query) },
      });
      return { ok: true, redirectTo: result.url };
    } catch (error) {
      console.error("consent failed", error);
      return { ok: false, message: "승인을 마치지 못했어요. 에이전트에서 다시 시작해 주세요." };
    }
  });
