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

  // Mathematics: typeset under the strict CSP, hostile input contained.
  const bomb = "\\def\\a{" + "x".repeat(900) + "}" + "\\a".repeat(350);
  const body = [
    "Euler: $e^{i\\pi}+1=0$, costing $5 and $10. <img src=x onerror=alert(1)>",
    "$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}$$",
    "\\[\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} \\overbrace{x+\\sqrt[3]{y}}^{z} \\xrightarrow{f} \\mathbb{R}\\]",
    "`$code$` \\(\\href{javascript:alert(1)}{click}\\) $\\includegraphics{https://example.invalid/a.png}$",
    "$\\frac{$ and $\\nosuchcommand$",
    "$$" + bomb + "$$",
    "$\\raisebox{40em}{\\rule{40em}{40em}}$ after $z_1$",
    "$$" + "a+".repeat(200) + "a$$",
  ].join("\n\n");
  for (const width of [375, 1080]) {
    const { page, problems } = await open("elm", width);
    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url()));
    if (width === 375) {
      await page.click("#new");
      await page.fill("[name=title]", "Formulas");
      await page.fill("textarea", body);
      await page.click("#compose .primary");
    } else await page.click("text=Formulas");
    await page.waitForSelector(".prose .tex");
    const started = Date.now();
    // The page stays responsive while a runaway formula is being abandoned.
    await page.click("#new");
    await page.click("#cancel");
    assert.ok(Date.now() - started < 1500);
    await page.waitForFunction(
      () => !document.querySelector(".tex:not([data-done])"),
      undefined,
      { timeout: 30000 },
    );
    const prose = page.locator(".prose");
    assert.ok((await prose.locator(".katex").count()) >= 6);
    assert.equal(await prose.locator(".katex-display").count(), 3);
    assert.equal(await page.locator("img, a[href], iframe").count(), 0);
    const literal = await prose.locator(".tex-literal").allTextContents();
    // The unbalanced brace never formed a formula, so it is plain text.
    assert.deepEqual(literal, ["$\\nosuchcommand$", "$$" + bomb + "$$"]);
    const text = await prose.innerText();
    for (const s of ["$5 and $10", "<img src=x", "`$code$`", "$\\frac{$"])
      assert.ok(text.includes(s), s);
    assert.equal(
      await page.evaluate(() => document.fonts.check("16px KaTeX_Main")),
      true,
    );
    assert.equal(
      await prose
        .locator(".katex svg")
        .first()
        .evaluate((e) => getComputedStyle(e).color),
      await prose.evaluate((e) => getComputedStyle(e).color),
    );
    // A huge box is clipped to its own message, never painted over the page.
    assert.equal(
      await page.evaluate(() => {
        const box = document.querySelector("article small")!;
        const r = box.getBoundingClientRect();
        return document.elementFromPoint(r.x + 2, r.y + 2) === box;
      }),
      true,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.ok(
      requests.every((u) => u.startsWith(url) || u.startsWith("blob:")),
    );
    assert.deepEqual(problems, []);
    if (process.env.PREVIEW)
      await page.screenshot({
        path: "/tmp/math-" + width + ".png",
        fullPage: true,
      });
    // These formulas make KaTeX attempt a style attribute; it must still apply.
    await page.evaluate(() => {
      const extra = document.createElement("div");
      extra.id = "extra";
      extra.textContent = "$\\vec{v}$";
      document.querySelector("main")!.append(extra);
      (window as any).AgoraMath.typeset(extra);
    });
    await page.waitForSelector("#extra .tex[data-done] svg");
    assert.match(
      await page
        .locator("#extra .katex svg")
        .evaluate((e: SVGElement) => e.style.width),
      /em$/,
    );
    console.log("math", width, "ok");
  }
} finally {
  await browser.close();
  service.close();
}
