import { Container } from "@cloudflare/containers";

/**
 * Where the MIP SDK talks: Entra sign-in, Azure Rights Management and its discovery, the policy sync service, and
 * the SDK's minimal telemetry. Nothing else is reachable, so a token the container holds cannot be sent elsewhere.
 * `*` is the library's glob and matches any run of characters, so `*.aadrm.com` covers tenant hosts such as
 * `x.rms.eu.aadrm.com` but not `aadrm.com.evil.example`.
 */
export const MIP_ALLOWED_HOSTS = [
  "*.aadrm.com",
  "*.microsoftonline.com",
  "login.windows.net",
  "*.protection.outlook.com",
  "*.o365syncservice.com",
  "*.informationprotection.azure.com",
  "*.events.data.microsoft.com",
];

/**
 * The Durable Object in front of the MIP decryption container (apps/mip, .NET + the MIP File SDK). It holds no
 * secrets and has no public route: only this Worker reaches it, and each request carries its own short-lived
 * tokens. `fetch` forwards to the container, which wakes on the first request and sleeps after five idle minutes.
 *
 * Egress goes through `ContainerProxy` (exported from the Worker entry), which lets only MIP_ALLOWED_HOSTS through.
 * HTTPS is intercepted too, so the container trusts Cloudflare's CA at start (apps/mip/entrypoint.sh).
 */
export class MipDecryptor extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";
  enableInternet = false;
  interceptHttps = true;
  allowedHosts = MIP_ALLOWED_HOSTS;
}
