import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { ownerAccess } from "../domain/access.ts";
import { DomainError } from "../domain/errors.ts";

export const ownerOnly = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const { getOwnerSession } = await import("../auth/session.ts");
  if (!(await getOwnerSession(getRequest().headers))) {
    throw new DomainError("forbidden", "Sign in first");
  }
  return next({ context: { access: ownerAccess("web", "dashboard") } });
});
