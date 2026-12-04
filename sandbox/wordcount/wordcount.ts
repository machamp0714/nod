// 文字列の語の数を数える
export function countWords(text: string): number {
  return text
    .split(/\s+/)
    .filter((word) => /[a-z\d]/i.test(word) && !/^\d+$/.test(word)).length;
}
