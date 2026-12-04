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

  test("補助平面の文字も 1 文字として上限を判定し、切り詰める", () => {
    expect([
      truncate("𠮷野", 2),
      truncate("𠮷野家", 2),
      truncate("A𠮷野家", 3),
    ]).toEqual(["𠮷野", "𠮷…", "A𠮷…"]);
  });

  test("max が 1 未満なら RangeError を投げる", () => {
    expect(() => truncate("abc", 0)).toThrow(RangeError);
  });
});
