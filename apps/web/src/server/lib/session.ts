export async function isSessionValid(request: Request): Promise<boolean> {
  const { getOwnerSession } = await import("../auth/session.ts");
  return (await getOwnerSession(request.headers)) !== null;
}
