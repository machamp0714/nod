import { expect, test } from "bun:test";
import { parseTags } from "./tagparse";

test("要求2: 空白で区切った # で始まる語の名前を出現順に返す", () => {
  expect(parseTags("hello #b world\t#a\n#c")).toEqual(["b", "a", "c"]);
});

test("要求3: 名前を小文字にそろえ、末尾の句読点を除く", () => {
  expect(parseTags("#Foo!! #Bar.")).toEqual(["foo", "bar"]);
});

test("要求3: 小文字にそろえるのは英字 A〜Z だけで、ほかの文字は変えない", () => {
  expect(parseTags("#ÉCAT! #écat")).toEqual(["Écat", "écat"]);
  expect(parseTags("#\u212A #k")).toEqual(["\u212A", "k"]);
});

test("要求4: 同じ名前のタグは最初のものだけを返す", () => {
  expect(parseTags("#foo #FOO #foo.")).toEqual(["foo"]);
});

test("要求5: 正規化した名前が空になるタグは返さない", () => {
  expect(parseTags("# #! #a")).toEqual(["a"]);
  expect(parseTags("#")).toEqual([]);
  expect(parseTags("#a #?.")).toEqual(["a"]);
});
