// 文字列を指定した長さに切り詰める（コードポイント単位）
export function truncate(text: string, max: number): string {
  if (max < 1) throw new RangeError("max は 1 以上にする");
  if (text.length <= max) return text;
  if (!Number.isInteger(max)) return `${text.slice(0, max - 1)}…`;

  let end = 0;
  for (let count = 1; end < text.length; count++) {
    const start = end;
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
    if (count === max) return end === text.length ? text : `${text.slice(0, start)}…`;
  }
  return text;
}
