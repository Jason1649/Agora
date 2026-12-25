// Typesets formulas in an element that holds only literal text.
globalThis.AgoraMath = (() => {
  const PATIENCE = 1000, // per formula
    BUDGET = 3000; // per message
  let worker,
    queue = Promise.resolve();
  const answer = (ms) =>
    new Promise((ok) => {
      const done = (value) => {
        clearTimeout(timer);
        worker.onmessage = worker.onerror = null;
        ok(value);
      };
      const timer = setTimeout(done, ms, null);
      worker.onmessage = (e) => done(e.data);
      worker.onerror = () => done(null);
    });
  function stop() {
    worker?.terminate();
    worker = null;
  }
  async function safe(job) {
    if (!worker) {
      worker = new Worker("/tex-worker.js");
      if ((await answer(15000)) !== "ready") return (stop(), false);
    }
    const reply = answer(PATIENCE);
    worker.postMessage({ tex: job.tex, display: job.display });
    const result = await reply;
    if (result === null) stop();
    return result === true;
  }
  function literal(span, job) {
    span.textContent = job.source;
    span.classList.add("tex-literal");
    span.title = "Shown as written: this formula could not be typeset.";
  }
  // KaTeX writes a few style attributes (\vec, \fcolorbox), which the content
  // policy ignores. Apply the same declarations through the style object.
  function restyle(root) {
    for (const node of root.querySelectorAll("[style]"))
      for (const rule of node.getAttribute("style").split(";")) {
        const at = rule.indexOf(":");
        if (at > 0)
          node.style.setProperty(
            rule.slice(0, at).trim(),
            rule.slice(at + 1).trim(),
          );
      }
  }
  async function run(jobs) {
    let spent = 0;
    for (const [span, job] of jobs) {
      if (!span.isConnected) return;
      const start = performance.now();
      if (spent < BUDGET && (await safe(job)) && span.isConnected)
        try {
          katex.render(job.tex, span, AgoraTex.options(job.display));
          restyle(span);
        } catch {
          literal(span, job);
        }
      else literal(span, job);
      spent += performance.now() - start;
      span.dataset.done = "";
    }
  }
  function typeset(element) {
    const parts = AgoraTex.split(element.textContent),
      jobs = [];
    const nodes = parts.map((part, i) => {
      if (typeof part === "string") {
        // Display formulas make their own line breaks.
        if (parts[i - 1]?.display) part = part.replace(/^\r?\n/, "");
        if (parts[i + 1]?.display) part = part.replace(/\r?\n$/, "");
        return document.createTextNode(part);
      }
      const span = document.createElement("span");
      span.className = part.display ? "tex tex-display" : "tex";
      span.textContent = part.source;
      jobs.push([span, part]);
      return span;
    });
    element.replaceChildren(...nodes);
    if (jobs.length) queue = queue.then(() => run(jobs)).catch(stop);
  }
  return { typeset };
})();
