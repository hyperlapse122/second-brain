import { createFileRoute } from "@tanstack/react-router";
import { isSessionValid } from "@/server/lib/session";
import { seoulDate } from "@/shared/seoul";

export const Route = createFileRoute("/api/export")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isSessionValid(request))) return Response.json({ error: "Sign in first" }, { status: 401 });
        const [{ exportBrain }, { ownerAccess }] = await Promise.all([import("@/server/domain/transfer"), import("@/server/domain/access")]);
        const data = await exportBrain(ownerAccess("web", "export"));
        return new Response(JSON.stringify(data), {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": `attachment; filename="second-brain-${seoulDate(data.exportedAt)}.json"`,
            "cache-control": "no-store",
          },
        });
      },
    },
  },
});
