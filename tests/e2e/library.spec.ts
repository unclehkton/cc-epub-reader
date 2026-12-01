import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  FIXTURE_LARGE,
  FIXTURE_READER,
  deleteBook,
  gotoLibrary,
  importEpub,
  waitForBookTitle,
} from "./helpers";

test.describe("library", () => {
  test("exports a stored EPUB as text-only Markdown offline", async ({
    page,
    context,
  }) => {
    await gotoLibrary(page);
    await importEpub(page, FIXTURE_READER);
    await waitForBookTitle(page, "閱讀夾具");
    await page.reload();
    await waitForBookTitle(page, "閱讀夾具");
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);

    const externalRequests: string[] = [];
    const appOrigin = new URL(page.url()).origin;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== appOrigin) {
        externalRequests.push(url.href);
      }
    });
    await page.getByRole("button", { name: "更多：閱讀夾具" }).click();
    const exportAction = page.getByRole("menuitem", { name: "匯出 Markdown" });
    await expect(exportAction).toBeVisible({ timeout: 3_000 });
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 10_000 }),
      exportAction.click(),
    ]);

    expect(download.suggestedFilename()).toBe("reader-fixture.md");
    const markdown = await readFile(await download.path(), "utf8");
    const headings = markdown.match(/^# .+$/gm);
    expect(headings).toEqual([
      "# 第一章 開端",
      "# 第二章 圖片與遠端",
      "# 第三章 敵意標記",
    ]);
    expect(markdown).toContain("软件、网络、里面、头发");
    expect(markdown).toContain("外部連結示例");
    expect(markdown).not.toMatch(
      /<img|!\[|privacy-trap\.example|example\.com|window\.__hostile|本地夾具圖/,
    );
    expect(externalRequests).toEqual([]);
    await expect(page.getByRole("button", { name: "開啟 閱讀夾具" })).toBeVisible();
  });

  test("imports two books, lists both, and deletes one after confirm", async ({
    page,
  }) => {
    await gotoLibrary(page);

    await importEpub(page, FIXTURE_READER);
    await waitForBookTitle(page, "閱讀夾具");
    await expect(page.getByText("1 本書")).toBeVisible();

    await importEpub(page, FIXTURE_LARGE);
    await waitForBookTitle(page, "長章節壓力夾具");
    await expect(page.getByText("2 本書")).toBeVisible();

    // Both titles remain listed.
    await expect(
      page.getByRole("button", { name: "開啟 閱讀夾具" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "開啟 長章節壓力夾具" }),
    ).toBeVisible();

    // Cancel path: open delete dialog then dismiss.
    await page.getByRole("button", { name: "更多：長章節壓力夾具" }).click();
    await page.getByRole("menuitem", { name: "刪除" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "取消" }).click();
    await expect(
      page.getByRole("button", { name: "開啟 長章節壓力夾具" }),
    ).toBeVisible();

    await deleteBook(page, "長章節壓力夾具");
    await expect(page.getByText("1 本書")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "開啟 閱讀夾具" }),
    ).toBeVisible();
  });
});
