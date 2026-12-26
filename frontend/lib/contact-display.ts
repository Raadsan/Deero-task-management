/** Real contact email for UI; hides system placeholders (e.g. client-…@deero.internal). */
export function visibleClientEmail(email: unknown): string {
  const value = String(email ?? "").trim();
  if (!value || value === "—") return "";
  if (value.includes("@deero.internal")) return "";
  if (/^client-[a-z0-9]+@/i.test(value)) return "";
  if (/^client-\d+@deero\.so$/i.test(value)) return "";
  return value;
}

export function displayContactEmail(email: unknown, empty = "—"): string {
  return visibleClientEmail(email) || empty;
}