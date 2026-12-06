export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const word of text.split(" ")) {
    if (!word.startsWith("#")) continue;
    const name = word.slice(1).toLowerCase().replace(/[.,!?]+$/, "");
    if (name === "") continue;
    if (seen.has(name)) continue;
    seen.add(name);
    tags.push(name);
  }
  return tags;
}
