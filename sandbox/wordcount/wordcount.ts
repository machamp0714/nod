// 文字列の語の数を数える
export function countWords(text: string): number {
  return text
    .split(/\s+/)
    .filter((word) => /[A-Za-z0-9]/.test(word) && !/^\d+$/.test(word)).length;
}
