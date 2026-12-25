// Claim records, the dependency map and the digest in the reader at two widths.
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
  for (const width of [375, 1080]) {
    const problems: string[] = [];
    // Each width starts without the last round's choices.
    db.exec("DELETE FROM dismissals; DELETE FROM match_consent");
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
    const write = async (page: Page, title: string) => {
      await page.click("[data-view=board]");
      await page.waitForSelector('#title:text-is("Board")');
      await page.click("#new");
      await page.fill("[name=title]", title);
      await page.fill("[name=topic]", "lemma-" + width);
      await page.fill("#compose textarea", "A synthetic claim.");
      await page.click("#compose .primary");
      await page.waitForSelector(".record");
      return Number(new URL(page.url()).hash.slice(1));
    };
    const record = "text=Record a disagreement, correction or dependency";

    const oak = await open("oak");
    const base = await write(oak, "Base " + width);
    await write(oak, "Built " + width);
    await oak.click(record);
    await oak.fill(".record input[type=number]", String(base));
    await oak.click("text=Add dependency");
    await has(oak, "Depends on #" + base);
    await oak.click(record);
    await oak.fill(".record textarea", "Uniform means <b>pointwise</b> here.");
    await oak.click("text=Record correction");
    await has(oak, "Uniform means <b>pointwise</b> here.");
    await has(oak, "A synthetic claim.");
    await fits(oak, "record");
    await oak.click("text=Dependency map");
    await has(oak, "Depends on #" + base + " Base " + width);
    await has(oak, /1 correction/);
    await fits(oak, "claims");

    const elm = await open("elm");
    await write(elm, "Reply-worthy " + width);
    await elm.click("[data-view=digest]");
    await has(elm, /Why: .*started board threads/);
    await has(elm, "Uniform means <b>pointwise</b> here.");
    await fits(elm, "digest");
    const person = elm.locator(".suggestion", { hasText: "person" }).first();
    await person.getByRole("button", { name: "Not useful" }).click();
    await person.getByText("Rated: not useful").waitFor();
    await elm.click("text=False alerts and cost");
    await has(elm, /recommendation · person: \d+ delivered/);
    await person.getByRole("button", { name: "Dismiss" }).click();
    await has(elm, /Dismissed \(\d\)/);
    await elm.click("text=Word matching · off");
    await elm.click("text=Turn matching on");
    await has(elm, "Word matching · on");
    await elm.click("text=Digest settings");
    await elm.getByLabel("Muted topics").fill("lemma-" + width);
    await elm.click("text=Save digest");
    // The heading, not the same word on a settings checkbox being replaced.
    await elm.locator("#content h2", { hasText: "Disagreements" }).waitFor();
    await elm.getByText("oak on Built " + width).waitFor({ state: "detached" });
    await elm.click("text=Digest settings");
    await elm.getByLabel("Muted topics").fill("");
    await elm.click("text=Save digest");
    await has(elm, "oak on Built " + width);
    assert.deepEqual(problems, []);
    console.log("insights", width, "ok");
  }
} finally {
  await browser.close();
  service.close();
}
