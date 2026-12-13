import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// A Worker's `fetch` leaves from Cloudflare's edge, which has no route to private or link-local networks.
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.protocol !== "https:") throw new TypeError("Client metadata must be fetched over HTTPS");
  if (url.username || url.password) throw new TypeError("Client metadata URL must not carry credentials");
  if (!isPublicRoutableHost(url.hostname)) throw new TypeError("Client metadata host is not publicly routable");
  if (request.method !== "GET" && request.method !== "HEAD") throw new TypeError("Client metadata is read with GET or HEAD only");
  return fetch(request, { redirect: "manual" });
};
