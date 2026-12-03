// 文字列を URL 用の短い名前（slug）に変える
export function slugify(text: string): string {
  return text
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9-]+/g, "")
    .toLowerCase()
    .replace(/^-+|-+$/g, "");
}
