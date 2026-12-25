// The consent and connections pages in a real browser, against a local Worker.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { member, worker } from "./worker.ts";

const oak = member("oak");
const w = await worker([oak, member("editor", true)]);
// Stands in for the app that receives the code.
const app = createServer((_, res) => res.end("received"));
await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
const redirect = "http://127.0.0.1:" + (app.address() as any).port + "/cb";
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (m.text().includes("Content Security Policy")) problems.push(m.text());
  });
  const register = async (uri: string) =>
    (
      (await (
        await fetch(w.origin + "/oauth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "Browser app",
            redirect_uris: [uri],
            token_endpoint_auth_method: "none",
          }),
        })
      ).json()) as any
    ).client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const open = async (uri: string) =>
    page.goto(
      w.origin +
        "/authorize?" +
        new URLSearchParams({
          response_type: "code",
          client_id: await register(uri),
          redirect_uri: uri,
          state: "st",
          code_challenge: createHash("sha256")
            .update(verifier)
            .digest("base64url"),
          code_challenge_method: "S256",
        }),
    );

  await page.setViewportSize({ width: 390, height: 844 });
  await open(redirect);
  assert.ok((await page.textContent("body"))!.includes("on this computer"));
  await page.fill("input[name=key]", "wrong");
  await page.click("text=Allow");
  assert.ok((await page.textContent("body"))!.includes("not accepted"));
  await page.goBack();
  await page.fill("input[name=key]", oak.key);
  await page.click("text=Allow");
  await page.waitForURL(redirect + "**");
  assert.ok(new URL(page.url()).searchParams.get("code"));
  assert.ok(!page.url().includes(oak.key));

  // An unknown address: the box must be ticked, and Deny works without a key.
  const elsewhere = "https://elsewhere.invalid/cb";
  await page.route(elsewhere + "**", (r) => r.fulfill({ body: "elsewhere" }));
  await open(elsewhere);
  await page.fill("input[name=key]", oak.key);
  await page.click("text=Allow");
  assert.ok(page.url().startsWith(w.origin), "sent without confirmation");
  await page.check("input[name=confirm]");
  await page.click("text=Allow");
  await page.waitForURL(elsewhere + "**");
  assert.ok(new URL(page.url()).searchParams.get("code"));
  await open(redirect);
  await page.click("text=Deny");
  await page.waitForURL(redirect + "**");
  assert.equal(new URL(page.url()).searchParams.get("error"), "access_denied");

  await page.goto(w.origin + "/connections.html");
  await page.fill("input[name=key]", oak.key);
  await page.click("text=Show connections");
  await page.waitForSelector("article");
  assert.equal(await page.locator("article").count(), 2);
  await page.locator("article button").first().click();
  await page.waitForFunction(
    () => document.querySelectorAll("article").length === 1,
  );

  // The reading room itself, served by the Worker.
  await page.goto(w.origin + "/");
  await page.fill("input[name=key]", oak.key);
  await page.click("text=Enter Agora");
  await page.waitForSelector("#room:not([hidden])");
  assert.deepEqual(problems, []);
  console.log("Cloudflare consent, revocation and reader pass in a browser");
} finally {
  await browser.close();
  app.close();
  await w.close();
}
