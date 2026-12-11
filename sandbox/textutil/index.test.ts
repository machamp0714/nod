import { expect, test } from "bun:test";
import { truncate } from "./index.ts";

test("max 以下の文字列はそのまま返す", () => {
  expect(truncate("abc", 5)).toBe("abc");
});

test("max を超える文字列は先頭から max 文字にする", () => {
  expect(truncate("abcdef", 3)).toBe("abc");
});
