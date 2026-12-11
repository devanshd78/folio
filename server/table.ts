// Only regular, single-line rows are eligible for a table answer. Retaining
// the full header and row lets a reader inspect all units and qualifiers.
export function tableCells(line: string): string[] | undefined {
  if (line.length > 900) return;
  const trimmed = line.trim();
  const pipe = trimmed.includes("|");
  const cells = pipe
    ? trimmed.replace(/^\||\|$/g, "").split("|").map((v) => v.trim())
    : trimmed.split(/\s{2,}|\t+/);
  return cells.length > 1 && (pipe ? cells.some(Boolean) : cells.every(Boolean))
    ? cells
    : undefined;
}

export function isHeader(line: string): boolean {
  const cells = tableCells(line);
  return !!cells && line.length <= 300 &&
    cells.every((c) =>
      Boolean(c) &&
      c.length <= 45 &&
      !c.includes(",") &&
      !/[.!?]$/.test(c) &&
      /\p{L}/u.test(c) &&
      !/\d/.test(c) &&
      !/^\p{Sc}/u.test(c),
    );
}

export function isDivider(line: string): boolean {
  return !!tableCells(line)?.every((c) => /^:?[-=]{3,}:?$/.test(c));
}
