import { MAX_CONTENT_CHARS } from "../domain/notes.ts";
import type { Actor, GithubItem, Remark } from "./github-api.ts";
import type { MirrorItem } from "./mirror.ts";

const MAX_BODY_CHARS = 30_000;
const MAX_REMARK_CHARS = 4_000;

const KIND_LABEL: Record<GithubItem["kind"], string> = { issue: "이슈", pull: "PR", discussion: "토론" };

const isBot = (actor: Actor) => actor?.__typename === "Bot";
/** GitHub shows a deleted account as `ghost`. */
const nameOf = (actor: Actor) => `@${actor?.login ?? "ghost"}`;
const minute = (iso: string) => iso.slice(0, 16).replace("T", " ");

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}\n\n…(이하 생략)` : text);
/** Text as a person reads it on GitHub: templates hide their instructions in HTML comments. */
const clean = (text: string, limit: number) => clip(text.replace(/<!--[\s\S]*?-->/g, "").replaceAll("\u0000", "").trim(), limit);

/** Whether a remark says something: a review left only to carry its line comments does not. */
const speaks = (remark: Remark) => remark.body.trim() !== "" || remark.about === "APPROVED" || remark.about === "CHANGES_REQUESTED";

const remarkText = (remark: Remark) => `### ${nameOf(remark.author)} · ${minute(remark.at)}${remark.about ? ` · ${remark.about}` : ""}\n\n${clean(remark.body, MAX_REMARK_CHARS)}`.trim();

const remarksOfPeople = (item: GithubItem) => item.remarks.filter((remark) => !isBot(remark.author) && speaks(remark));

/** Whether a bot opened the item and no person has said anything. */
export const isBotNoise = (item: GithubItem) => isBot(item.author) && remarksOfPeople(item).length === 0;

/**
 * The note of an item. What bots say is left out, and so is the update time, so a bot's comment does not make the note
 * look changed.
 */
export function noteFor(item: GithubItem): Omit<MirrorItem, "version"> {
  const remarks = remarksOfPeople(item);
  const ref = `${item.repo.nameWithOwner}#${item.number}`;
  const header = [
    `- 종류: ${KIND_LABEL[item.kind]} (${ref})`,
    `- 상태: ${item.state}`,
    `- 작성: ${nameOf(item.author)} · ${minute(item.createdAt)}`,
    item.assignees.length ? `- 담당: ${item.assignees.map((login) => `@${login}`).join(", ")}` : "",
    item.labels.length ? `- 라벨: ${item.labels.join(", ")}` : "",
    `- 링크: ${item.url}`,
  ].filter(Boolean).join("\n");
  const sections = [header, clean(item.body, MAX_BODY_CHARS), remarks.length ? `## 대화\n\n${remarks.map(remarkText).join("\n\n")}` : ""];
  return {
    externalId: item.id,
    title: `${item.title.trim() || "(제목 없음)"} (${ref})`,
    kind: "reference",
    content: clip(sections.filter(Boolean).join("\n\n"), MAX_CONTENT_CHARS - 100),
    externalUrl: item.url,
    tags: ["github", `github:${item.kind}`],
    createdAt: Date.parse(item.createdAt),
    locator: { repo: item.repo.id },
  };
}
