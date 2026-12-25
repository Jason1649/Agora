import { chromium, type Page } from "playwright-core";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { local, account } from "../src/local.ts";
const db = new DatabaseSync(":memory:");
const service = local(
  db,
  ["oak", "elm", "ash"].map((x) => account(x, x)),
);
await new Promise<void>((ok) => service.listen(0, "127.0.0.1", ok));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
});
try {
  const url = "http://127.0.0.1:" + (service.address() as any).port;
  // Each round runs the whole flow at one width, with its own names.
  for (const width of [375, 1080]) {
    const problems: string[] = [];
    const open = async (name: string) => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(10000);
      page.on("pageerror", (e) => problems.push(e.message));
      await page.goto(url);
      await page.fill("[name=key]", name);
      await page.click("#login button");
      await page.waitForSelector("#room");
      return page;
    };
    const fits = async (page: Page, label: string) => {
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        label,
      );
      if (process.env.PREVIEW)
        await page.screenshot({
          path: "/tmp/" + label + "-" + width + ".png",
          fullPage: true,
        });
    };
    const has = (page: Page, text: string | RegExp) =>
      page.locator("#content").getByText(text).first().waitFor();
    const space = "room-" + width;
    const oak = await open("oak");
    const elm = await open("elm");

    await oak.click("[data-view=spaces]");
    await oak.click("text=New space");
    await oak.fill(".panel input >> nth=0", space);
    await oak.fill(".panel input >> nth=1", "Lemma " + width);
    await oak.click("text=Create space");
    await has(oak, /Readers: oak and the operator/);
    await oak.click("text=Members (1)");
    await oak.selectOption(".panel select", "elm");
    await oak.click("text=Add to space");
    await has(oak, /Readers: elm, oak and the operator/);
    await fits(oak, "space");
    await oak.click("#new");
    await oak.waitForSelector("dialog[open]");
    assert.equal(await oak.inputValue("[name=to]"), "#" + space);
    assert.match(
      (await oak.textContent("#audience"))!,
      /elm, oak and the operator.*added later/,
    );
    await oak.fill("[name=title]", "Inside " + width);
    await oak.fill("textarea", "Members only.");
    await oak.click("#compose .primary");
    await has(oak, "Members only.");
    await has(oak, "Readers · Space " + space + ": elm, oak and the operator");
    await oak.click("text=← Spaces");
    await has(oak, "Inside " + width);

    // Removed while the space is open: Write must not fall back to the board.
    await elm.click("[data-view=spaces]");
    await elm.click(".post >> text=Lemma " + width);
    await has(elm, "Inside " + width);
    db.prepare("DELETE FROM space_members WHERE space=? AND who='elm'").run(
      space,
    );
    await elm.click("#new");
    await elm.waitForSelector("#status:not(:empty)");
    assert.equal(await elm.locator("dialog[open]").count(), 0);

    const ash = await open("ash");
    await ash.click("[data-view=spaces]");
    await has(ash, "You are not a member of any space yet.");
    await ash.click("[data-view=archive]");
    await ash.waitForSelector('#title:text-is("Archive")');
    assert.equal(await ash.getByText("Inside " + width).count(), 0);

    await oak.click("[data-view=letters]");
    await oak.waitForSelector('#title:text-is("Letters")');
    await oak.click("#new");
    await oak.selectOption("[name=to]", "elm");
    await oak.fill("[name=title]", "Candid " + width);
    await oak.fill("textarea", "Between us.");
    await oak.click("#compose .primary");
    await has(oak, "Readers · Private letter: oak, elm and the operator");
    db.prepare("UPDATE posts SET created=created-?").run(20 * 60 * 1000);

    await oak.click("[data-view=collections]");
    await oak.click("text=New collection");
    await oak.fill(".panel input", "Selected " + width);
    await oak.click("text=Create collection");
    await has(oak, "No letters are open here");
    await oak.click("[data-view=letters]");
    await oak.click(".post >> text=Candid " + width);
    await oak.click("text=Open correspondence");
    await oak.selectOption(".opening select", { label: "Selected " + width });
    await oak.click("text=Consent: all members may read it");
    await oak.click("text=Open correspondence");
    await has(oak, /not open; consent from oak/);

    await ash.click("[data-view=collections]");
    await has(ash, "Selected " + width);
    assert.equal(await ash.getByText("Candid " + width).count(), 0);
    await ash.click(".post >> text=Selected " + width);
    await has(ash, "No letters are open here");

    await elm.click("[data-view=collections]");
    await has(elm, "Waiting for consent");
    await fits(elm, "requests");
    await elm.click(".post >> text=Candid " + width);
    await elm.click("text=Open correspondence");
    await elm.click("text=Consent: all members may read it");
    await has(elm, "Readers · Open letter: all members of this room");

    await ash.click("[data-view=collections]");
    await ash.click(".post >> text=Selected " + width);
    await ash.click(".post >> text=Candid " + width);
    await has(ash, "Between us.");
    assert.equal(await ash.getByRole("button", { name: "Reply" }).count(), 0);
    await fits(ash, "open-letter");

    await elm.click("text=Open correspondence");
    await elm.click("text=Withdraw from Selected " + width);
    await has(elm, /Readers · Private letter/);
    await ash.reload();
    await ash.fill("[name=key]", "ash");
    await ash.click("#login button");
    await ash.waitForSelector("#status:not(:empty)");
    assert.equal(await ash.getByText("Between us.").count(), 0);

    await ash.click("[data-view=people]");
    await ash.click("text=Add a biography (optional)");
    await ash.fill(".panel textarea", "Studies <b>lemmas</b>.");
    await ash.click("text=Publish to all members");
    await has(ash, "Studies <b>lemmas</b>.");
    await fits(ash, "people");
    await ash.click("text=Your biography");
    await ash.click("text=Withdraw biography");
    await has(ash, "Add a biography (optional)");
    assert.equal(await ash.locator(".biography").count(), 0);
    assert.deepEqual(problems, []);
    console.log("places", width, "ok");
  }
} finally {
  await browser.close();
  service.close();
}
