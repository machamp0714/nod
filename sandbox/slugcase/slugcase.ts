export function slugify(text: string): string {
  return text.replace(/[ \t\n]+/g, "-").replace(/^-+|-+$/g, "");
}
