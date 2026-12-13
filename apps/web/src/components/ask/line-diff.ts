export type DiffRow = { op: "same" | "del" | "add"; text: string } | { op: "skip"; count: number };

const MAX_CELLS = 400_000;

/** Line diff by longest common subsequence, with unchanged runs folded to `context` lines around each change. */
export function lineDiff(before: string, after: string, context = 1): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > MAX_CELLS) {
    return [...a.map((text) => ({ op: "del" as const, text })), ...b.map((text) => ({ op: "add" as const, text }))];
  }
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const rows: Array<{ op: "same" | "del" | "add"; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      rows.push({ op: "same", text: a[i]! });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      rows.push({ op: "del", text: a[i++]! });
    } else {
      rows.push({ op: "add", text: b[j++]! });
    }
  }
  const near = (k: number) => rows.slice(Math.max(0, k - context), k + context + 1).some((r) => r.op !== "same");
  const folded: DiffRow[] = [];
  for (let k = 0; k < rows.length; k++) {
    if (rows[k]!.op !== "same" || near(k)) {
      folded.push(rows[k]!);
      continue;
    }
    const last = folded.at(-1);
    if (last?.op === "skip") last.count++;
    else folded.push({ op: "skip", count: 1 });
  }
  return folded;
}
