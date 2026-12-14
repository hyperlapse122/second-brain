import { clip, clipNotice, type NoteView } from "../views.ts";


export const place = (v: Pick<NoteView, "workspace" | "container">) => `${v.workspace}/${v.container ?? "Inbox"}`;

export function noteLine(v: NoteView): string {
  const bits = [place(v), v.kind, v.status === "canonical" ? "" : v.status, v.pinned ? "pinned" : "", v.tags.length ? v.tags.map((t) => `#${t}`).join(" ") : ""];
  if (v.due) bits.push(`due ${v.due}${v.done ? " (done)" : ""}`);
  if (v.suggested && !v.container) bits.push("new" in v.suggested ? `suggested: new ${v.suggested.kind} ${v.suggested.name}` : `suggested: ${v.suggested.name} [${v.suggested.id}]`);
  return `[${v.id}] ${v.title} — ${bits.filter(Boolean).join(" · ")} · updated ${v.updated.slice(0, 10)}`;
}

export function noteBlock(v: NoteView, maxChars: number): string {
  const header = [noteLine(v), `created ${v.created} · source ${v.source}${v.client ? `/${v.client}` : ""}`];
  if (v.summary) header.push(`summary: ${v.summary}`);
  if (v.highlights.length) header.push(`highlights:\n${v.highlights.map((h) => `- ${h}`).join("\n")}`);
  return `${header.join("\n")}\n\n${clip(v.content, maxChars)}${clipNotice(v.content, maxChars)}`;
}
