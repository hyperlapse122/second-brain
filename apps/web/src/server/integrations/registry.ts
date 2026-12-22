import { INTEGRATION_PROVIDERS } from "../db/schema.ts";
import type { Provider } from "./types.ts";

export type ProviderName = (typeof INTEGRATION_PROVIDERS)[number];

const loaders: Record<ProviderName, () => Promise<{ provider: Provider }>> = {
  notion: () => import("./notion.ts"),
  ical: () => import("./ical.ts"),
  imap: () => import("./imap.ts"),
  m365: () => import("./m365.ts"),
  google: () => import("./google.ts"),
  github: () => import("./github.ts"),
};

export async function loadProvider(name: ProviderName): Promise<Provider> {
  return (await loaders[name]()).provider;
}
