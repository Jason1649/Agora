import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "../web/tex.js";
const { split, options, limits } = (globalThis as any).AgoraTex;
const katex = createRequire(import.meta.url)("katex");
const formulas = (s: string) =>
  split(s)
    .filter((p: any) => typeof p !== "string")
    .map((p: any) => [p.tex, p.display]);

test("finds delimited mathematics", () => {
  assert.deepEqual(formulas("Let $x^2$ and \\(y\\)."), [
    ["x^2", false],
    ["y", false],
  ]);
  assert.deepEqual(formulas("$$\n\\sum_i a_i\n$$ then \\[b\\]"), [
    ["\n\\sum_i a_i\n", true],
    ["b", true],
  ]);
  assert.deepEqual(formulas("$\\text{if $n>0$}$"), [
    ["\\text{if $n>0$}", false],
  ]);
});

test("leaves everything else literal", () => {
  for (const s of [
    "It costs $5 and $10.",
    "A lone $ sign, $ spaced $.",
    "`$x$` and ```\n$$y$$\n```",
    "$a\n\nb$",
    "\\(never closed",
    "$$ $$",
    "<img src=x onerror=alert(1)>",
  ])
    assert.deepEqual(split(s), [s], s);
  assert.deepEqual(split("\\$x\\$"), ["$x$"]);
});

test("bounds hostile messages", () => {
  const start = performance.now();
  for (const s of [
    "$".repeat(32000),
    "$a ".repeat(10000),
    "\\(".repeat(16000),
    "`$".repeat(16000),
    "${".repeat(16000),
  ])
    split(s);
  assert.ok(performance.now() - start < 5000);
  assert.equal(formulas("$x$ ".repeat(1000)).length, limits.count);
  assert.equal(formulas("$" + "x".repeat(limits.formula + 1) + "$").length, 0);
});

test("renderer refuses links, images, markup and runaway macros", () => {
  const render = (tex: string) => katex.renderToString(tex, options(false));
  for (const tex of [
    "\\href{javascript:alert(1)}{x}",
    "\\url{https://example.invalid}",
    "\\includegraphics{https://example.invalid/x.png}",
    "\\htmlData{a=b}{x}",
    "\\htmlStyle{color:red}{x}",
    "\\text{<img src=x onerror=alert(1)>}",
  ]) {
    const out = render(tex).replace(/<annotation.*?<\/annotation>/gs, "");
    assert.doesNotMatch(out, /<a[\s>]|<img|data-a=|style="color:red/, tex);
  }
  for (const tex of [
    "\\def\\a{\\a}\\a",
    "\\def\\a{\\a\\a}\\a",
    "\\def\\a{x}" + "\\edef\\a{\\a\\a}".repeat(40),
    "\\frac{",
  ])
    assert.throws(() => render(tex), tex);
});
