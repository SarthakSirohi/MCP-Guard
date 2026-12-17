// =============================================================
// MCP Guard, Day 5: a helper that both text detectors use
// =============================================================

// -------------------------------------------------------------
// Collect every piece of text inside a value, however deep it is.
//   { a: "x", b: { c: ["y"] } }   gives   ["a", "x", "b", "c", "y"]
// This is recursive: the function calls itself for each inner box.
// The keys ("a", "b", "c") count too, because text can hide there.
// -------------------------------------------------------------
export function collectStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...collectStrings(inner)]);
  }
  return []; // a number, true/false or null has no text
}
