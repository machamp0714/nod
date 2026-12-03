// 文字列を URL 用の短い名前（slug）に変える
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .join("-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "");
}
