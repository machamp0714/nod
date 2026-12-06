export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const word of text.split(/\s+/)) {
    if (!word.startsWith("#")) continue;
    const name = word
      .slice(1)
      .replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32))
      .replace(/[.,!?]+$/, "");
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    tags.push(name);
  }
  return tags;
}
