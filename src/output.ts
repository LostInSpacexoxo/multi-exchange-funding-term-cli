type Row = Record<string, unknown>;
function csvCell(value: unknown) {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const s = Array.isArray(value) ? value.join("/") : String(value);
  const safe = /^[\s\p{Cc}]*[=+@\-＝＋＠－]|^[\t\r\n]/u.test(s) ? "'" + s : s;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function csv(rows: Row[]) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  return [keys, ...rows.map((row) => keys.map((k) => row[k]))]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}
export function table(rows: Row[]) {
  if (!rows.length) return "No eligible funding pairs.";
  const keys = Object.keys(rows[0]);
  const data = [
    keys,
    ...rows.map((r) =>
      keys.map((k) => {
        const v = r[k];
        if (v == null || v === "") return "—";
        return typeof v === "number" && !Number.isInteger(v)
          ? v.toFixed(3)
          : String(v);
      }),
    ),
  ];
  const widths = keys.map((_, i) =>
    Math.max(...data.map((row) => row[i].length)),
  );
  return data
    .map((row) =>
      row
        .map((v, i) => v.padEnd(widths[i]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
