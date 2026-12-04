// 文字列の語の数を数える
export function countWords(text: string): number {
  return text
    .split(/\s+/)
    .filter((word) => word.length > 0 && word !== "-" && !/^\d+$/.test(word)).length;
}
