import { env } from "cloudflare:workers";
import type { MipResolver } from "./mip.ts";
import { openMip } from "./mip-binding.ts";
import type { MailContext } from "./pipeline.ts";
import type { MailPolicy } from "./policy.ts";

/** Resolves the decryptor at most once per sync, and only when a protected mail or file turns up. */
function once(resolve: MipResolver): MipResolver {
  let opened: ReturnType<MipResolver> | undefined;
  return () => (opened ??= resolve());
}

/** What the shared mail pipeline needs for one integration's sync. */
export function mailContext(workspaceId: string, policy: MailPolicy): MailContext {
  return { policy, ai: env.AI, mip: once(() => openMip(workspaceId)) };
}
