// 文字列を指定した長さに切り詰める
export function truncate(text: string, max: number): string {
  if (max < 1) throw new RangeError("max は 1 以上にする");
  if (text.length <= max) return text;

  let count = 0;
  let end = 0;
  for (const character of text) {
    count++;
    if (count <= max - 1) {
      end += character.length;
      continue;
    }
    if (count <= max && end + character.length === text.length) return text;
    return `${text.slice(0, end)}…`;
  }
  return count <= max ? text : "…";
}
