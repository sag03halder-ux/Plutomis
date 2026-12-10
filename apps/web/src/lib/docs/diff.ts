/** Line diff for the suggestion panel: longest common subsequence over lines. Pure. */

export interface DiffLine {
  kind: "same" | "add" | "remove";
  text: string;
}

const MAX_CELLS = 4_000_000;

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  // Strip the shared head and tail first: most suggestions touch a small part of the text.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const out: DiffLine[] = a.slice(0, head).map((text) => ({ kind: "same", text }));

  if (midA.length * midB.length > MAX_CELLS) {
    // too big for the table: show it as a plain replacement
    out.push(...midA.map((text) => ({ kind: "remove" as const, text })), ...midB.map((text) => ({ kind: "add" as const, text })));
  } else {
    const n = midA.length;
    const m = midB.length;
    const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i]![j] = midA[i] === midB[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { out.push({ kind: "same", text: midA[i]! }); i++; j++; }
      else if (table[i + 1]![j]! >= table[i]![j + 1]!) { out.push({ kind: "remove", text: midA[i]! }); i++; }
      else { out.push({ kind: "add", text: midB[j]! }); j++; }
    }
    while (i < n) out.push({ kind: "remove", text: midA[i++]! });
    while (j < m) out.push({ kind: "add", text: midB[j++]! });
  }
  out.push(...a.slice(a.length - tail).map((text) => ({ kind: "same" as const, text })));
  return out;
}

/** `[Ann](gp:user/u1)` shown as `@Ann`, so the panel reads like the doc. */
export function plainRefs(md: string): string {
  return md.replace(/\[((?:\\.|[^\\[\]])*)\]\(gp:[a-z_]+\/[^)\s]*\)/g, (_m, label: string) => `@${label.replace(/\\([\\[\]])/g, "$1")}`);
}
