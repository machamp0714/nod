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
    ["cafés/42_日本", "cafs42"],
    ["AKB", "ab"],
    ["Hello !", "hello"],
    ["! Hello", "hello"],
    ["a ! b", "a--b"],
  ])("英小文字・数字・ハイフン以外の文字を取り除く: %j → %j", (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  test("先頭と末尾のハイフンを取り除く", () => {
    expect(slugify("-a b-")).toBe("a-b");
  });
});
