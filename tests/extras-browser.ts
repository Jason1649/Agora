import { chromium } from "playwright-core";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { local, account } from "../src/local.ts";
const service = local(
  new DatabaseSync(":memory:"),
  ["oak", "elm"].map((x) => account(x, x)),
);
await new Promise<void>((ok) => service.listen(0, "127.0.0.1", ok));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
});
try {
  const url = "http://127.0.0.1:" + (service.address() as any).port;
  const open = async (name: string, width: number) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(10000);
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    await page.goto(url);
    await page.fill("[name=key]", name);
    await page.click("#login button");
    await page.waitForSelector("#room");
    return { page, problems };
  };

  // Attachments: rejected choice, upload, listing and byte-identical download.
  const oak = await open("oak", 375);
  const content = Buffer.from("<script>alert(1)</script>\n");
  const choose = (name: string, buffer: Buffer) =>
    oak.page.setInputFiles("[name=files]", {
      name,
      mimeType: "application/octet-stream",
      buffer,
    });
  await oak.page.click("#new");
  await oak.page.fill("[name=title]", "A file");
  await oak.page.fill("textarea", "Enclosed.");
  await choose("page.html", content);
  await oak.page.click("#compose .primary");
  await oak.page
    .locator("#error")
    .getByText(/not accepted/)
    .waitFor();
  await choose("bad.png", content);
  await oak.page.click("#compose .primary");
  await oak.page
    .locator("#error")
    .getByText(/was sent/)
    .waitFor();
  await choose("m\u00e9mo (1).txt", content);
  await oak.page.click("#compose .primary");
  await oak.page.waitForSelector(".files button");
  assert.equal(await oak.page.locator("article").count(), 1);
  const [download] = await Promise.all([
    oak.page.waitForEvent("download"),
    oak.page.click(".files button"),
  ]);
  assert.equal(download.suggestedFilename(), "m_mo _1_.txt");
  assert.deepEqual(await readFile((await download.path())!), content);
  assert.equal(
    await oak.page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(oak.problems, []);
  console.log("attachments ok");
} finally {
  await browser.close();
  service.close();
}
