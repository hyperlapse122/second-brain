import { createFileRoute } from "@tanstack/react-router";
import { isSessionValid } from "@/server/lib/session";

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      // Mount-time hydrate for the server-authoritative client: the transcript lives in D1, not browser storage.
      GET: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.json({ error: "Sign in first" }, { status: 401 });
        const [{ reconstructChat }, { askPersistence }] = await Promise.all([
          import("@tanstack/ai-persistence"),
          import("@/server/ai/ask-persistence"),
        ]);
        // This brain has one owner, so the session gate above is the authorization boundary; thread ids are UUIDs.
        return reconstructChat(askPersistence(), request, { authorize: () => true });
      },
      POST: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.json({ error: "Sign in first" }, { status: 401 });

        const [{ chatParamsFromRequest, toServerSentEventsResponse }, { askStream }, { ownerAccess }, { DomainError, httpStatus }] = await Promise.all([
          import("@tanstack/ai"),
          import("@/server/domain/ask"),
          import("@/server/domain/access"),
          import("@/server/domain/errors"),
        ]);
        const params = await chatParamsFromRequest(request);
        const workspace = typeof params.forwardedProps.workspace === "string" ? params.forwardedProps.workspace : undefined;
        const abortController = new AbortController();
        request.signal.addEventListener("abort", () => abortController.abort());
        try {
          const stream = await askStream(ownerAccess("web", "ask"), {
            messages: params.messages,
            threadId: params.threadId,
            runId: params.runId,
            parentRunId: params.parentRunId,
            resume: params.resume,
            workspace,
            abortController,
          });
          return toServerSentEventsResponse(stream, { abortController });
        } catch (error) {
          if (error instanceof DomainError) return Response.json({ error: error.message }, { status: httpStatus(error) });
          throw error;
        }
      },
    },
  },
});
