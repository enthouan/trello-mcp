import { CATALOG_PREVIEW_CATEGORIES } from "../support/site.js";
import { assertNoPageOverflow, expect, gotoLoaded, test } from "./support.js";

test("tool catalog filters by search, category, and behavior", async ({
  page,
}) => {
  await gotoLoaded(page, "/reference/tools/");
  const catalog = page.locator("[data-tool-catalog]");
  const search = page.getByRole("searchbox", { name: "Search tools" });
  const category = page.getByRole("combobox", { name: "Category" });
  const behavior = page.getByRole("combobox", { name: "Behavior" });
  const status = catalog.getByRole("status");
  const reset = catalog.getByRole("button", { name: "Reset" });

  await expect(catalog.locator("[data-catalog-controls]")).toBeVisible();
  await search.fill("CARD_CREATE");
  await expect(status).toHaveText("1 of 77 tools shown");
  await expect(catalog.locator("#card_create")).toBeVisible();
  await search.fill("permanently delete a Trello card");
  await expect(status).toHaveText("1 of 77 tools shown");
  await expect(catalog.locator("#card_delete")).toBeVisible();
  await search.fill("filePath");
  await expect(status).toHaveText("1 of 77 tools shown");
  await expect(catalog.locator("[data-tool-card]:visible")).toHaveCount(1);
  await expect(
    catalog.locator('[data-tool-name="card_attachment_upload"]'),
  ).toBeVisible();

  await reset.click();
  await category.selectOption("checklists");
  await expect(status).toHaveText("10 of 77 tools shown");
  await expect(catalog.locator("[data-tool-card]:visible")).toHaveCount(10);

  await reset.click();
  await behavior.selectOption({ label: "Read only" });
  await expect(status).toHaveText("40 of 77 tools shown");
  const read = catalog
    .locator("#card_get")
    .getByRole("group", { name: "Tool behavior" });
  await expect(read).toHaveText("Read-only");

  await reset.click();
  await behavior.selectOption({ label: "Writes data" });
  await expect(status).toHaveText("37 of 77 tools shown");
  await expect(catalog.locator('[data-tool-name="card_create"]')).toBeVisible();
  await expect(catalog.locator('[data-tool-name="card_get"]')).toBeHidden();

  await expect(
    catalog.locator('[data-behavior="additive"]:visible'),
  ).toHaveCount(10);
  await expect(
    catalog.locator('[data-behavior="destructive"]:visible'),
  ).toHaveCount(27);
  const creation = catalog
    .locator("#card_create")
    .getByRole("group", { name: "Tool behavior" });
  await expect(creation).toBeVisible();
  await expect(creation.getByText("Additive", { exact: true })).toBeVisible();
  await expect(
    creation.getByText("May change on repeat", { exact: true }),
  ).toBeVisible();

  await reset.click();
  await behavior.selectOption({ label: "Potentially destructive" });
  await expect(status).toHaveText("27 of 77 tools shown");
  const setter = catalog
    .locator("#card_checklist_item_set_checked")
    .getByRole("group", { name: "Tool behavior" });
  await expect(
    setter.getByText("May overwrite or remove", { exact: true }),
  ).toBeVisible();
  await expect(
    setter.getByText("No added effect on repeat", { exact: true }),
  ).toBeVisible();
  const upload = catalog
    .locator("#card_attachment_upload")
    .getByRole("group", { name: "Tool behavior" });
  await expect(
    upload.getByText("May overwrite or remove", { exact: true }),
  ).toBeVisible();
  await expect(
    upload.getByText("May change on repeat", { exact: true }),
  ).toBeVisible();
  await expect(catalog.locator("#card_delete")).toContainText(
    "permanently delete a Trello card",
  );
  await expect(catalog.locator("#card_create")).toBeHidden();

  await reset.click();
  await search.fill("no-such-trello-tool-or-input");
  await expect(status).toHaveText("0 of 77 tools shown");
  await expect(catalog.locator("[data-catalog-empty]")).toBeVisible();

  await reset.click();
  await page.goto("/reference/tools/#card_create", {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator('[data-tool-name="card_create"]')).toBeVisible();
  await expect(page).toHaveURL(/\/reference\/tools\/#card_create$/);
});

test("a combined search survives refresh, history and reset without recording each keystroke", async ({
  page,
}) => {
  await gotoLoaded(page, "/reference/tools/?source=docs");
  const search = page.getByRole("searchbox", { name: "Search tools" });
  const category = page.getByRole("combobox", { name: "Category" });
  const behavior = page.getByRole("combobox", { name: "Behavior" });
  const status = page.locator("[data-catalog-status]");
  const length = await page.evaluate(() => history.length);
  await search.pressSequentially("card_");
  await search.press("Enter");
  await category.selectOption("cards");
  await behavior.selectOption("write");
  await expect(page).toHaveURL(
    /\?source=docs&q=card_&category=cards&behavior=write$/,
  );
  await expect(status).toHaveText("9 of 77 tools shown");
  await expect(
    page.locator("[data-tool-group]:visible [data-category-count]"),
  ).toHaveText("9 tools");
  await expect(page.locator("#card_create")).toBeVisible();
  await expect(page.locator("#card_delete")).toBeVisible();
  await expect(page.locator("#card_get")).toBeHidden();
  expect(await page.evaluate(() => history.length)).toBe(length + 3);

  await page.reload();
  await expect(search).toHaveValue("card_");
  await expect(category).toHaveValue("cards");
  await expect(behavior).toHaveValue("write");
  await expect(status).toHaveText("9 of 77 tools shown");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "https://trello-mcp.com/reference/tools/",
  );

  await page.goBack();
  await expect(behavior).toHaveValue("all");
  await expect(status).toHaveText("12 of 77 tools shown");
  await page.goBack();
  await expect(category).toHaveValue("all");
  await expect(search).toHaveValue("card_");
  await page.goBack();
  await expect(search).toHaveValue("");
  await expect(status).toHaveText("77 of 77 tools shown");
  await page.goForward();
  await expect(search).toHaveValue("card_");

  await search.fill("missing & unknown");
  await expect(page.locator("[data-catalog-empty]")).toBeVisible();
  await expect(page.locator("[data-tool-group]:visible")).toHaveCount(0);
  await page.reload();
  await expect(search).toHaveValue("missing & unknown");
  await expect(status).toHaveText("0 of 77 tools shown");
  await page.getByRole("button", { name: "Reset" }).press("Enter");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/reference\/tools\/\?source=docs$/);
  await expect(status).toHaveText("77 of 77 tools shown");
  await page.goBack();
  await expect(search).toHaveValue("missing & unknown");
  await expect(status).toHaveText("0 of 77 tools shown");
});

test("links preserve filters and reveal the target even when shared filters are stale", async ({
  page,
}) => {
  await gotoLoaded(
    page,
    "/reference/tools/?q=card_create&behavior=write&via=guide",
  );
  await page
    .getByRole("link", { name: "Link to card_create", exact: true })
    .press("Enter");
  await expect(page).toHaveURL(
    /\?q=card_create&behavior=write&via=guide#card_create$/,
  );
  await page.reload();
  await expect(page.locator("#card_create")).toBeInViewport();
  await expect(page.locator("[data-catalog-status]")).toHaveText(
    "1 of 77 tools shown",
  );
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page).toHaveURL(/\?via=guide#card_create$/);

  await page.getByRole("combobox", { name: "Behavior" }).selectOption("read");
  await expect(page).toHaveURL(/\?via=guide&behavior=read$/);
  await page.goBack();
  await expect(page).toHaveURL(/\?via=guide#card_create$/);
  await expect(page.locator("#card_create")).toBeVisible();

  await gotoLoaded(
    page,
    "/reference/tools/?via=guide&category=boards&behavior=read#card_create",
  );
  await expect(page.locator("#card_create")).toBeInViewport();
  await expect(page).toHaveURL(/\?via=guide#card_create$/);
  await gotoLoaded(
    page,
    "/reference/tools/?category=invalid&behavior=unknown#tool-group-cards",
  );
  await expect(page.locator("#tool-group-cards")).toBeInViewport();
  await expect(page.locator("[data-catalog-status]")).toHaveText(
    "77 of 77 tools shown",
  );
});

test("tool inputs expand from keyboard and remain complete without JavaScript", async ({
  browser,
  page,
}) => {
  await gotoLoaded(page, "/reference/tools/");
  const details = page
    .locator('[data-tool-name="card_create"]')
    .locator("details.tool-inputs");
  const summary = details.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(details).toContainText("2 required, 5 optional");
  await expect(details).toContainText(
    "Destination list id where the new card should be created.",
  );

  await expect(details).toContainText('"top" or "bottom" or number');
  await expect(details).toContainText('Default "bottom"');

  const context = await browser.newContext({ javaScriptEnabled: false });
  const noScriptPage = await context.newPage();
  try {
    const response = await noScriptPage.goto("/reference/tools/", {
      waitUntil: "domcontentloaded",
    });
    expect(response?.status()).toBe(200);
    await expect(noScriptPage.locator("[data-tool-card]")).toHaveCount(77);
    await expect(noScriptPage.locator("[data-tool-group]")).toHaveCount(13);
    await expect(noScriptPage.locator("[data-catalog-controls]")).toBeHidden();
    const createCard = noScriptPage.locator("#card_create");
    await expect(createCard).toBeVisible();
    await expect(
      createCard.getByText("May change on repeat", { exact: true }),
    ).toBeVisible();
    await expect(noScriptPage.locator("#card_delete")).toContainText(
      "permanently delete a Trello card",
    );
  } finally {
    await context.close();
  }
});

test("catalog filters and expanded cards fit 390px and 320px viewports", async ({
  page,
}) => {
  for (const width of [390, 320]) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 568 });
      await gotoLoaded(page, "/reference/tools/");
      const catalog = page.locator("[data-tool-catalog]");
      const controls = catalog.locator("[data-catalog-controls]");
      if (width === 390) {
        await expect(controls.getByRole("searchbox")).toBeInViewport({
          ratio: 1,
        });
        await expect(controls.getByLabel("Behavior")).toBeInViewport({
          ratio: 1,
        });
        const legend = page.getByText(
          "How to read behavior labels and results",
          { exact: true },
        );
        const selection = page.locator(
          'main a[href="/reference/configuration/#tool-selection"]',
        );
        await expect(selection).toBeHidden();
        await legend.press("Enter");
        await expect(selection).toBeVisible();
        await legend.press("Space");
        await expect(selection).toBeHidden();
      }
      await page
        .getByRole("combobox", { name: "Behavior" })
        .selectOption({ label: "Potentially destructive" });
      await page
        .getByRole("searchbox", { name: "Search tools" })
        .fill("filePath");
      const card = catalog.locator('[data-tool-name="card_attachment_upload"]');
      const summary = card.locator("details.tool-inputs summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      await expect(card.locator("details.tool-inputs")).toHaveAttribute(
        "open",
        "",
      );

      for (const element of [controls, card]) {
        const bounds = await element.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return {
            clientWidth: node.clientWidth,
            left: box.left,
            right: box.right,
            scrollWidth: node.scrollWidth,
          };
        });
        expect(bounds.left).toBeGreaterThanOrEqual(-1);
        expect(bounds.right).toBeLessThanOrEqual(width + 1);
        expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth + 1);
      }
      expect(
        await summary.evaluate(
          (element) => element.getBoundingClientRect().height,
        ),
      ).toBeGreaterThanOrEqual(44);
      await page.getByRole("button", { name: "Reset" }).click();
      await page
        .getByRole("searchbox", { name: "Search tools" })
        .fill("label_update");
      const colors = catalog.locator("#label_update details");
      await colors.locator("summary").press("Space");
      await expect(colors).toContainText("lime_light");
      expect(
        await colors.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      await assertNoPageOverflow(page, `catalog at ${width}px`);
    });
  }
});

test("catalog uses parallel cards on a wide content area", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoLoaded(page, "/reference/tools/#tool-group-cards");
  const cards = page.locator(
    '[aria-labelledby="tool-group-cards"] [data-tool-card]',
  );
  const [first, second] = await Promise.all([
    cards.nth(0).boundingBox(),
    cards.nth(1).boundingBox(),
  ]);
  expect(first).not.toBeNull();
  expect(second).not.toBeNull();
  expect(Math.abs((first?.y ?? 0) - (second?.y ?? 0))).toBeLessThan(2);
  expect(second?.x ?? 0).toBeGreaterThan(
    (first?.x ?? 0) + (first?.width ?? 0) - 2,
  );
});

test("homepage catalog preview links categories and reflows at 320px", async ({
  page,
}) => {
  await gotoLoaded(page, "/");
  const preview = page.locator("[data-catalog-preview]");
  for (const [category, label] of CATALOG_PREVIEW_CATEGORIES) {
    await expect(
      preview.getByRole("link", { name: label, exact: true }),
    ).toHaveAttribute("href", `/reference/tools/#tool-group-${category}`);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  const geometry = await preview.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
  await assertNoPageOverflow(page, "homepage catalog preview at 320px");
});
