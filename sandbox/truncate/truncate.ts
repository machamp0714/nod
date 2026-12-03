// 文字列を指定した長さに切り詰める
export function truncate(text: string, max: number): string {
  if (max < 1) throw new RangeError("max は 1 以上にする");
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
