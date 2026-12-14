/** Groups whose content is formatting data, not text. */
const SKIPPED_GROUPS = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "themedata", "colorschememapping", "datastore", "latentstyles", "listtable", "listoverridetable", "generator"]);

/** Best-effort plain text from RTF: enough to read a protected message's body when the container found no HTML. */
export function rtfToText(rtf: string): string {
  const out: string[] = [];
  const skipDepth: number[] = [];
  let depth = 0;
  let unicodeSkip = 0;
  for (let i = 0; i < rtf.length; ) {
    const c = rtf[i]!;
    if (c === "{") {
      depth++;
      i++;
      const control = /^\\(\*\\)?([a-z]+)/i.exec(rtf.slice(i, i + 40));
      if (control && (control[1] || SKIPPED_GROUPS.has(control[2]!.toLowerCase()))) skipDepth.push(depth);
    } else if (c === "}") {
      if (skipDepth.at(-1) === depth) skipDepth.pop();
      depth--;
      i++;
    } else if (c === "\\") {
      const rest = rtf.slice(i + 1, i + 40);
      const hex = /^'([0-9a-f]{2})/i.exec(rest);
      const word = /^([a-z]+)(-?\d+)? ?/i.exec(rest);
      if (hex) {
        if (!skipDepth.length && unicodeSkip === 0) out.push(String.fromCharCode(parseInt(hex[1]!, 16)));
        else if (unicodeSkip > 0) unicodeSkip--;
        i += 4;
      } else if (word) {
        const [whole, name = "", arg] = word;
        if (!skipDepth.length) {
          if (name === "par" || name === "line") out.push("\n");
          else if (name === "tab") out.push("\t");
          else if (name === "u" && arg) {
            const code = Number(arg);
            out.push(String.fromCharCode(code < 0 ? code + 65536 : code));
            unicodeSkip = 1;
          }
        }
        i += 1 + whole.length;
      } else {
        if (!skipDepth.length && "\\{}".includes(rest[0] ?? "")) out.push(rest[0]!);
        i += 2;
      }
    } else {
      if (c !== "\r" && c !== "\n" && !skipDepth.length) {
        if (unicodeSkip > 0) unicodeSkip--;
        else out.push(c);
      }
      i++;
    }
  }
  return out.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
