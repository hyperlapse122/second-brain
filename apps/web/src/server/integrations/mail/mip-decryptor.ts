import { Container } from "@cloudflare/containers";

/**
 * The Durable Object in front of the MIP decryption container (apps/mip, .NET + the MIP File SDK). It holds no
 * secrets and has no public route: only this Worker reaches it, and each request carries its own short-lived
 * tokens. `fetch` forwards to the container, which wakes on the first request and sleeps after five idle minutes.
 * Internet access stays on (the Container default) because the SDK calls Azure RMS and Microsoft's policy service.
 */
export class MipDecryptor extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";
}
