import type { FileCaptureMeta } from "@h82/brain-api";
import type { OutboxItem } from "./outbox";

/** What the server is told about an item, whose `once` makes a second send return the note of the first. */
export function captureRequest({ key, at, workspace, source, body }: OutboxItem) {
  const common = { title: body.title, workspace: workspace ?? undefined, source, once: { key, at } };
  if (body.type === "text") return { type: "text" as const, json: { ...common, content: body.content, url: body.url } };
  // The server takes the file's name from here: the part's name can arrive percent-encoded.
  const meta: FileCaptureMeta = { ...common, name: body.name, content: body.content };
  return { type: "file" as const, meta, file: { name: body.name, mimeType: body.mimeType } };
}
