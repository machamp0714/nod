import { expect, test } from "bun:test";
import { parseTags } from "./tagparse";

test("要求2: 空白で区切った # で始まる語の名前を出現順に返す", () => {
  expect(parseTags("hello #b world #a")).toEqual(["b", "a"]);
});

test("要求3: 名前を小文字にそろえ、末尾の句読点を除く", () => {
  expect(parseTags("#Foo! #Bar.")).toEqual(["foo", "bar"]);
  expect(parseTags("#Foo!!")).toEqual(["foo"]);
});

test("要求4: 同じ名前のタグは最初のものだけを返す", () => {
  expect(parseTags("#foo #FOO #foo.")).toEqual(["foo"]);
});

test("要求5: 名前が空になるタグは返さない", () => {
  expect(parseTags("# #! #a")).toEqual(["a"]);
});
