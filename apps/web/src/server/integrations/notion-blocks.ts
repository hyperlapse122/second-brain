export interface RichText {
  plain_text: string;
  href?: string | null;
  annotations?: { bold?: boolean; code?: boolean };
}

export interface NotionBlock {
  type: string;
  has_children?: boolean;
  children?: NotionBlock[];
  [type: string]: unknown;
}

export function richText(parts: RichText[] | undefined): string {
  return (parts ?? [])
    .map((p) => {
      let t = p.plain_text;
      if (p.annotations?.code) t = `\`${t}\``;
      else if (p.annotations?.bold && t.trim()) t = `**${t}**`;
      return p.href ? `[${t}](${p.href})` : t;
    })
    .join("");
}

const rt = (block: NotionBlock): string => richText((block[block.type] as { rich_text?: RichText[] } | undefined)?.rich_text);

function line(block: NotionBlock, depth: number, number: number): string | null {
  const pad = "  ".repeat(depth);
  const data = (block[block.type] ?? {}) as Record<string, unknown>;
  switch (block.type) {
    case "paragraph":
      return pad + rt(block);
    case "heading_1":
      return `# ${rt(block)}`;
    case "heading_2":
      return `## ${rt(block)}`;
    case "heading_3":
      return `### ${rt(block)}`;
    case "bulleted_list_item":
      return `${pad}- ${rt(block)}`;
    case "numbered_list_item":
      return `${pad}${number}. ${rt(block)}`;
    case "to_do":
      return `${pad}- [${data.checked ? "x" : " "}] ${rt(block)}`;
    case "quote":
      return `${pad}> ${rt(block)}`;
    case "callout":
      return `${pad}> ${rt(block)}`;
    case "toggle":
      return `${pad}- ${rt(block)}`;
    case "code":
      return `\`\`\`${String(data.language ?? "")}\n${rt(block)}\n\`\`\``;
    case "divider":
      return "---";
    case "child_page":
      return `${pad}- ${String(data.title ?? "")} (sub-page)`;
    case "bookmark":
    case "link_preview":
    case "embed":
      return data.url ? `${pad}${String(data.url)}` : null;
    case "equation":
      return `$$${String(data.expression ?? "")}$$`;
    case "table_row":
      return `| ${((data.cells as RichText[][] | undefined) ?? []).map(richText).join(" | ")} |`;
    default:
      return null;
  }
}

export function blocksToMarkdown(blocks: readonly NotionBlock[], depth = 0): string {
  const out: string[] = [];
  let number = 0;
  for (const block of blocks) {
    number = block.type === "numbered_list_item" ? number + 1 : 0;
    const text = line(block, depth, number);
    if (text !== null) out.push(text);
    if (block.children?.length) out.push(blocksToMarkdown(block.children, block.type === "table" ? depth : depth + 1));
  }
  return out.filter((l) => l !== "").join("\n");
}

export function pageTitle(properties: Record<string, { type: string; title?: RichText[] }> | undefined): string {
  for (const property of Object.values(properties ?? {})) {
    if (property.type === "title") return richText(property.title).trim();
  }
  return "";
}
