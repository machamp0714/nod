import { describe, expect, test } from "bun:test";
import { countWords } from "./wordcount";

describe("countWords", () => {
  test("空白で区切った語の数を返す", () => {
    expect(countWords("a  b\tc\nd")).toBe(4);
  });

  test("空文字列と空白だけの入力では 0 を返す", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("  \n")).toBe(0);
  });
});
