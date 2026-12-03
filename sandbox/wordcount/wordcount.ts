// 文字列の語の数を数える
export function countWords(text: string): number {
  return text
    .split(/\s+/)
    .filter((word) => /[a-z0-9]/i.test(word) && !/^\d+$/.test(word)).length;
}
