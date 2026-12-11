export function slugify(text: string): string {
  return text
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/[ \t\n]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
