import { describe, expect, test } from "bun:test";
import { slugify } from "./slugify";

describe("slugify", () => {
  test("英字を小文字にする", () => {
    expect(slugify("Hello")).toBe("hello");
  });

  test("連続した空白を1つのハイフンにする", () => {
    expect(slugify("a  b   c")).toBe("a-b-c");
  });

  test.each([
    ["Hello, World!", "hello-world"],
    ["A/B_2", "ab2"],
    ["猫", ""],
    ["K", ""],
    ["! a !", "a"],
  ])("英小文字・数字・ハイフン以外を取り除く: %j", (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  test("先頭と末尾のハイフンを取り除く", () => {
    expect(slugify("-a b-")).toBe("a-b");
  });
});
