import { describe, expect, test } from "bun:test";
import { truncate } from "./truncate";

describe("truncate", () => {
  test("max 以下ならそのまま返す", () => {
    expect(truncate("abc", 3)).toBe("abc");
  });

  test("max を超えたら max - 1 文字に … を足す", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abcdef", 4)).toHaveLength(4);
  });

  test.each([
    ["𠮷野", "𠮷野"],
    ["𠮷野家", "𠮷…"],
  ])("補助平面文字を 1 文字として数える: %s", (text, expected) => {
    expect(truncate(text, 2)).toBe(expected);
  });

  test("max が 1 未満なら RangeError を投げる", () => {
    expect(() => truncate("abc", 0)).toThrow(RangeError);
  });
});
