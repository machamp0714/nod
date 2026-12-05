import { existsSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { region } from "./helpers";
import { DOC, ISSUE, MISSING_FILE, SPEC_FILE } from "./issue-detail-data";

test.use({ dataset: "issue-detail" });

// 本文のエディタ（Markdown の原文を常に編集できる contenteditable）
const bodyEditor = (page: Page) => page.getByRole("textbox", { name: "本文" });
// SPEC_BODY の「## 目的」の段落の1行目と2行目
const LINE = "/search の p95 を 200ms 以下にする。";
const NEXT_LINE = "計測は本番相当のデータで行う。";

test("Document はタイトル、パス、本文の Markdown の原文を出す", async ({ page }) => {
  await page.goto(`/documents/${DOC.spec}`);
  await expect(page.getByRole("heading", { level: 1, name: "検索 API の高速化 設計" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "検索 API の高速化 設計" })).toHaveCount(1);
  await expect(page.getByText(SPEC_FILE, { exact: false })).toBeVisible();
  const editor = bodyEditor(page);
  await expect(editor).toContainText("## 方針");
  await expect(editor).toContainText("- (workspace_id, created_at) の複合インデックスを足す");
  // 段落の中の改行は、原文の行のまま改行して見せる（1段落につながない。NOD-225）
  const first = await editor.getByText(LINE, { exact: true }).boundingBox();
  const second = await editor.getByText(NEXT_LINE, { exact: true }).boundingBox();
  expect(second?.y).toBeGreaterThan((first?.y ?? 0) + (first?.height ?? 0) - 1);
});

// 完了条件：ファイルがなければタイトルと「ファイルが見つかりません」
test("ファイルが見つからない Document はタイトルと「ファイルが見つかりません」を出す", async ({ page }) => {
  await page.goto(`/documents/${DOC.missing}`);
  await expect(page.getByRole("heading", { level: 1, name: "nod 設計" })).toBeVisible();
  await expect(page.getByText(MISSING_FILE, { exact: false })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("ファイルが見つかりません");
});

test("Issue 詳細から Document に移り、再読み込みしても同じ画面が出る", async ({ page }) => {
  await page.goto(`/issues/${ISSUE.main}`);
  await region(page, "Documents").getByRole("link", { name: "nod 設計" }).click();
  await expect(page).toHaveURL(new RegExp(`/documents/${DOC.missing}$`));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "nod 設計" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("ファイルが見つかりません");

  await page.goBack();
  await region(page, "Documents").getByRole("link", { name: "検索 API の N+1 解消 実装計画" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "検索 API の N+1 解消 実装計画" })).toBeVisible();
  await expect(bodyEditor(page)).toContainText("### Task 2: インデックス設計");
});

test("数字でない Document の ID は、API を呼ばずに見つかりませんと出す", async ({ page }) => {
  await page.goto("/documents/abc");
  await expect(page.getByRole("heading", { level: 1, name: "Document が見つかりません" })).toBeVisible();
});

test.describe("存在しない Document", () => {
  test.use({ allowedConsoleErrors: [/status of 404/] });

  test("再試行を待たずに見つかりませんと出す", async ({ page }) => {
    await page.goto("/documents/999");
    await expect(page.getByRole("heading", { level: 1, name: "Document が見つかりません" })).toBeVisible({ timeout: 2_000 });
  });
});

const specPath = (nod: { repo(name: string): string }) => join(nod.repo("api-server"), SPEC_FILE);
const readSpec = (nod: { repo(name: string): string }) => readFileSync(specPath(nod), "utf8");

// 本文の行の右端をクリックして、その行の末尾にカーソルを置く
async function clickLineEnd(page: Page, text: string) {
  const box = await bodyEditor(page).getByText(text, { exact: true }).boundingBox();
  if (!box) throw new Error(`${text} の行が見えない`);
  await page.mouse.click(box.x + box.width - 2, box.y + box.height / 2);
}

// blur と Cmd+S はすぐ保存する。自動保存（入力が止まって 1 秒後）より前に書かれたことを確かめる待ち時間
const IMMEDIATE = { timeout: 600 };

// NOD-225：本文はクリックでフォームに切り替えず、Markdown の原文をその場で編集して自動で保存する
test.describe("本文の編集", () => {
  test("本文をクリックした位置にそのまま入力でき、枠つきの入力欄に切り替わらない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await expect(editor).toBeFocused();
    await expect(page.locator("textarea")).toHaveCount(0);
    await page.keyboard.type("（追記）");
    await expect(editor).toContainText(`${LINE}（追記）`);
    await editor.blur();
    // 編集していない行は変わらない
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（追記）`));
    await page.reload();
    await expect(bodyEditor(page)).toContainText(`${LINE}（追記）`);
  });

  test("本文にフォーカスしても（クリックでも Tab でも）本文の枠・背景・書体・余白・位置が変わらない", async ({ page }) => {
    await page.goto(`/documents/${DOC.spec}`);
    const editor = bodyEditor(page);
    // 本文から main までの各要素の見た目と位置
    const look = () =>
      editor.evaluate((el) => {
        const rows: string[] = [];
        for (let e: Element | null = el; e && e.tagName !== "MAIN"; e = e.parentElement) {
          const c = getComputedStyle(e);
          const r = e.getBoundingClientRect();
          rows.push(
            [
              c.outlineStyle,
              c.outlineWidth,
              c.borderTopWidth,
              c.borderRightWidth,
              c.borderBottomWidth,
              c.borderLeftWidth,
              c.borderTopColor,
              c.boxShadow,
              c.backgroundColor,
              c.fontFamily,
              c.fontSize,
              c.lineHeight,
              c.padding,
              r.x,
              r.y,
              r.width,
              r.height,
            ].join("|"),
          );
        }
        return rows;
      });
    const before = await look();
    await editor.getByText(LINE, { exact: true }).click();
    await expect(editor).toBeFocused();
    expect(await look()).toEqual(before);

    await page.getByRole("button", { name: "Issue をリンク" }).focus();
    for (let i = 0; i < 20 && !(await editor.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(editor).toBeFocused();
    expect(await look()).toEqual(before);
  });

  test("入力が止まると、本文から離れなくても自動で保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（自動）");
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}（自動）`));
    await expect(bodyEditor(page)).toBeFocused();
  });

  test("Cmd+S（Ctrl+S）ですぐ保存し、ブラウザの保存を止める", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.evaluate(() => {
      window.addEventListener("keydown", (e) => {
        if (e.key === "s") document.body.dataset.savePrevented = String(e.defaultPrevented);
      });
    });
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（保存）");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（保存）`));
    await expect(page.locator("body")).toHaveAttribute("data-save-prevented", "true");
  });

  test("本文の先頭の見出しを直して保存すると、タイトルが追従する", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, "# 検索 API の高速化 設計");
    await page.keyboard.type(" 改");
    await bodyEditor(page).blur();
    await expect(page.getByRole("heading", { level: 1, name: "検索 API の高速化 設計 改" })).toBeVisible();
    expect(readSpec(nod)).toBe(original.replace("# 検索 API の高速化 設計", "# 検索 API の高速化 設計 改"));
  });

  test("Cmd+Z（Ctrl+Z）で入力を戻せ、保存済みのファイルからも消える", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（戻す）");
    await expect.poll(() => readSpec(nod)).toContain("（戻す）");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(bodyEditor(page)).not.toContainText("（戻す）");
    await expect.poll(() => readSpec(nod)).toBe(original);
  });

  test("Esc では入力を取り消さない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（残す）");
    await page.keyboard.press("Escape");
    const editor = bodyEditor(page);
    await expect(editor).toContainText(`${LINE}（残す）`);
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}（残す）`));
  });

  test("日本語の変換中の Esc・Enter では入力を消さず、改行もしない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("変換");
    const editor = bodyEditor(page);
    // 変換の確定・取り消しの Enter・Esc は isComposing が立った keydown として届く
    for (const key of ["Escape", "Enter"]) {
      await editor.evaluate((el, k) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, isComposing: true, bubbles: true, cancelable: true })), key);
    }
    await expect(editor).toBeFocused();
    await editor.blur();
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe(original.replace(LINE, `${LINE}変換`));
  });

  test("日本語の変換中は、入力が止まっても変換中の文字を保存しない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "へんかん", selectionStart: 4, selectionEnd: 4 });
    await expect(bodyEditor(page)).toContainText(`${LINE}へんかん`);
    // 自動保存の待ち時間（1 秒）を過ぎても、変換中の文字はファイルに書かない
    await page.waitForTimeout(2_000);
    expect(readSpec(nod)).toBe(original);
    await cdp.send("Input.insertText", { text: "変換" });
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}変換`));
  });

  test("保存の送信中に続けた入力は、送信が終わったあとに保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    let first = true;
    await page.route(`**/api/documents/${DOC.spec}/content`, async (route) => {
      if (first) {
        first = false;
        await held;
      }
      await route.continue();
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("一");
    await page.keyboard.press("ControlOrMeta+s");
    await page.keyboard.type("二");
    await page.keyboard.press("ControlOrMeta+s");
    release();
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}一二`));
  });

  test("ファイルがない Document は編集できない", async ({ page }) => {
    await page.goto(`/documents/${DOC.missing}`);
    await page.getByRole("status").click();
    await expect(bodyEditor(page)).toHaveCount(0);
  });
});

test.describe("本文の編集の競合", () => {
  test.use({ allowedConsoleErrors: [/status of 409/] });

  test("ほかで書き換えられていたら入力を残して「読み直す」を出し、読み直すと最新の mtime で保存できる", async ({ page, nod }) => {
    const external = "# 検索 API の高速化 設計\n\nほかの変更\n";
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("私の入力");
    writeFileSync(specPath(nod), external);
    utimesSync(specPath(nod), new Date(), new Date(Date.now() + 5_000));
    await page.keyboard.press("ControlOrMeta+s");
    const editor = bodyEditor(page);
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    await expect(editor).toContainText("私の入力");
    expect(readSpec(nod)).toBe(external);
    // 外の変更を上書きする手段は出さない
    await expect(page.getByRole("button", { name: /上書き/ })).toHaveCount(0);

    // 失敗の後は、入力が止まっても本文から離れても送り直さない
    const failed = puts;
    await page.keyboard.type("続き");
    await page.waitForTimeout(1_500);
    await editor.blur();
    await page.waitForTimeout(300);
    expect(puts).toBe(failed);
    // 送り直すのは Cmd+S（Ctrl+S）。失敗した入力は保存済みとして扱わないので、送り直して再び 409 になる
    await editor.focus();
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => puts).toBe(failed + 1);
    await expect(page.getByRole("alert")).toHaveText("ファイルがほかで変更されています。読み直してください");
    expect(readSpec(nod)).toBe(external);

    await page.getByRole("button", { name: "読み直す" }).click();
    await expect(editor).toContainText("ほかの変更");
    await expect(editor).not.toContainText("私の入力");
    await expect(page.getByRole("alert")).toHaveCount(0);
    // 読み直す前の入力には Cmd+Z で戻らない
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).not.toContainText("私の入力");
    // 読み直した後の mtime で送るので、今度は 409 にならずに保存できる
    await clickLineEnd(page, "ほかの変更");
    await page.keyboard.type("と読み直した後の変更");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => readSpec(nod), IMMEDIATE).toBe("# 検索 API の高速化 設計\n\nほかの変更と読み直した後の変更\n");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// クリップボードの画像の貼り付けを、ClipboardEvent を送って再現する
async function pasteImage(target: Locator) {
  await target.evaluate((el, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG_BASE64);
}

// ファイルのドロップを、DragEvent を送って再現する
async function dropImage(target: Locator, name: string) {
  await target.evaluate(
    (el, [b64, fileName]) => {
      const bytes = Uint8Array.from(atob(b64 as string), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], fileName as string, { type: "image/png" }));
      el.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    },
    [PNG_BASE64, name],
  );
}

const IMAGE = /!\[\]\((images\/\d{8}-\d{6}-[a-z0-9]{4}\.png)\)/;

// NOD-3：画像を貼り付け・ドロップすると .md の横の images/ に保存して本文に入れる
test.describe("本文への画像の貼り付け・ドロップ", () => {
  test("本文にカーソルがあるときに画像を貼ると、カーソル位置に入り、images/ に保存されて自動で保存される", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText(new RegExp(`${literal(LINE)}${IMAGE.source}`));
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`${literal(LINE)}${IMAGE.source}\n${literal(NEXT_LINE)}`));
    const saved = readSpec(nod);
    const rel = IMAGE.exec(saved)?.[1] as string;
    expect(existsSync(join(dirname(specPath(nod)), rel))).toBe(true);
    expect(saved.replace(IMAGE, "")).toBe(original);
  });

  test("本文にフォーカスが無いときに画像を貼ると、本文の末尾に入る", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await pasteImage(page.locator("main"));
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`^${literal(original)}${IMAGE.source}\n$`));
  });

  test("本文にカーソルがあるときに画像をドロップすると、空白を - にしたファイル名でカーソル位置に入る", async ({ page, nod }) => {
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await dropImage(bodyEditor(page), "my shot.png");
    await expect.poll(() => readSpec(nod)).toContain(`${LINE}![](images/my-shot.png)\n`);
    expect(existsSync(join(dirname(specPath(nod)), "images/my-shot.png"))).toBe(true);
  });

  test("本文にフォーカスが無いときに画像をドロップすると、本文の末尾に入る", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await dropImage(bodyEditor(page).getByText(LINE, { exact: true }), "dropped.png");
    await expect.poll(() => readSpec(nod)).toBe(`${original}![](images/dropped.png)\n`);
  });

  test("アップロード中は自動保存・Cmd+S・blur のどれでも保存せず、終わったら blur を待たずに保存する", async ({ page, nod }) => {
    const original = readSpec(nod);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    await page.route(`**/api/documents/${DOC.spec}/assets`, async (route) => {
      await held;
      await route.continue();
    });
    let puts = 0;
    page.on("request", (req) => {
      if (req.method() === "PUT" && req.url().endsWith(`/api/documents/${DOC.spec}/content`)) puts++;
    });
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(editor).toContainText(/!\[アップロード中…\]\(uploading-[a-z0-9]{8}\)/);
    // 仮の文字列より前に入力して、仮の文字列の位置をずらす
    await page.keyboard.press("Home");
    await page.keyboard.type("前置き");
    await page.keyboard.press("ControlOrMeta+s");
    await page.waitForTimeout(1_500);
    await editor.blur();
    await page.waitForTimeout(300);
    expect(puts).toBe(0);
    expect(readSpec(nod)).toBe(original);
    release();
    await expect.poll(() => readSpec(nod)).toMatch(new RegExp(`前置き${literal(LINE)}${IMAGE.source}\n`));
    expect(readSpec(nod)).not.toContain("uploading-");
    await expect(editor).not.toBeFocused();
  });

  test("関連 Issue の入力欄への貼り付けは本文に取らない", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.goto(`/documents/${DOC.spec}`);
    await page.getByRole("button", { name: "Issue をリンク" }).click();
    await pasteImage(page.getByRole("textbox", { name: "リンクする Issue ID" }));
    await expect(bodyEditor(page)).not.toContainText("アップロード中");
    await expect(page.getByRole("textbox", { name: "リンクする Issue ID" })).toBeFocused();
    expect(readSpec(nod)).toBe(original);
  });
});

test.describe("本文への画像のアップロードの失敗", () => {
  test.use({ allowedConsoleErrors: [/status of 400/] });

  test("アップロードに失敗したらその画像の仮の文字列だけを消してエラーを出し、ほかの入力は残す", async ({ page, nod }) => {
    const original = readSpec(nod);
    await page.route(`**/api/documents/${DOC.spec}/assets`, (route) =>
      route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: { code: "INVALID", message: "画像ではありません" } }) }),
    );
    await page.goto(`/documents/${DOC.spec}`);
    await clickLineEnd(page, LINE);
    await page.keyboard.type("（残る）");
    const editor = bodyEditor(page);
    await pasteImage(editor);
    await expect(page.getByRole("alert")).toHaveText("画像を保存できませんでした：画像ではありません");
    await expect(editor).not.toContainText("uploading-");
    await expect(editor).toContainText(`${LINE}（残る）`);
    await expect.poll(() => readSpec(nod)).toBe(original.replace(LINE, `${LINE}（残る）`));
  });
});

// 原文を正規表現の中にそのまま入れる
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
