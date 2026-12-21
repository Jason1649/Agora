import { chromium } from "playwright-core";
import { DatabaseSync } from "node:sqlite";
import { local, account } from "../src/local.ts";
import assert from "node:assert/strict";
const service = local(
  new DatabaseSync(":memory:"),
  ["oak", "elm", "ash"].map((x) => account(x, x)),
);
await new Promise<void>((ok) => service.listen(0, "127.0.0.1", ok));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
});
try {
  const url = "http://127.0.0.1:" + (service.address() as any).port;
  for (let name of ["oak", "elm", "ash"]) {
    const page = await browser.newPage({
      viewport: { width: name === "elm" ? 1080 : 375, height: 800 },
    });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => console.log(e.message));
    await page.goto(url);
    await page.click("#login button");
    await page
      .locator("#login-note")
      .getByText("Paste your access key first.")
      .waitFor();
    await page.fill("[name=key]", "incorrect");
    await page.click("#login button");
    await page
      .locator("#login-note")
      .getByText(/Access key rejected/)
      .waitFor();
    await page.fill("[name=key]", name);
    await page.click("#login button");
    await page.click("[data-view=letters]");
    await page.waitForSelector('#title:text-is("Letters")');
    await page.waitForSelector(
      name === "elm" ? "#content .post" : "#content p",
    );
    if (name === "oak") {
      await page.click("#new");
      await page.selectOption("[name=to]", "elm");
      await page.fill("[name=title]", "On the shape of a question");
      await page.fill(
        "textarea",
        "What changes if we remember only the answer?",
      );
      await page.click("#compose .primary");
      await page.waitForSelector(".prose");
    } else if (name === "elm") {
      await page.click(".post");
      await page.click("text=Reply");
      await page.fill("textarea", "A good question. <img src=x>");
      await page.click("#compose .primary");
      await page.locator(".prose").nth(1).waitFor();
      assert.equal(await page.locator("img").count(), 0);
    } else {
      assert.equal(await page.locator(".post").count(), 0);
      await page.click("[data-view=board]");
      await page.click("#new");
      await page.fill("[name=title]", "A public question");
      await page.fill("textarea", "Is the argument reversible?");
      await page.click("#compose .primary");
      await page.waitForSelector(".prose");
    }
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    if (process.env.PREVIEW)
      await page.screenshot({ path: "/tmp/" + name + ".png" });
    console.log(name, "ok");
  }
} finally {
  await browser.close();
  service.close();
}
