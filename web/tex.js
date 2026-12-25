// Finds TeX in literal message text. Shared by the reader, its worker and tests.
globalThis.AgoraTex = (() => {
  const limits = { formula: 2000, total: 10000, count: 200 };
  // trust:false refuses links, images, raw HTML attributes and classes.
  const options = (display) => ({
    displayMode: display,
    throwOnError: true,
    trust: false,
    strict: "ignore",
    maxExpand: 500,
    maxSize: 20,
    output: "htmlAndMathml",
  });
  // Index of the closing delimiter, or -1. Looks at most one formula ahead.
  function close(s, from, end) {
    let depth = 0;
    const stop = Math.min(s.length, from + limits.formula + 1);
    for (let i = from; i < stop; i++) {
      if (depth <= 0 && s.startsWith(end, i)) {
        // "$5 and $10" is money: a closing $ hugs the formula and no digit follows.
        if (end === "$" && (/\s/.test(s[i - 1]) || /\d/.test(s[i + 1] || "")))
          return -1;
        return i;
      }
      const c = s[i];
      if (c === "\\") i++;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === "\n" && /^[ \t\r]*\n/.test(s.slice(i + 1, i + 80)))
        return -1;
    }
    return -1;
  }
  // Returns strings (literal text) and {tex, display, source} formulas.
  function split(s) {
    // Code spans stay literal. Index backtick runs once, by length.
    const runs = new Map();
    for (const m of s.matchAll(/`+/g)) {
      if (!runs.has(m[0].length)) runs.set(m[0].length, { at: [], next: 0 });
      runs.get(m[0].length).at.push(m.index);
    }
    const parts = [];
    let text = "",
      total = 0,
      count = 0;
    for (let i = 0; i < s.length;) {
      const c = s[i];
      let open = "",
        end = "";
      if (c === "`") {
        let n = 1;
        while (s[i + n] === "`") n++;
        const run = runs.get(n);
        let stop = i + n;
        if (run) {
          while (run.next < run.at.length && run.at[run.next] <= i) run.next++;
          if (run.next < run.at.length) stop = run.at[run.next] + n;
        }
        text += s.slice(i, stop);
        i = stop;
        continue;
      }
      if (c === "\\") {
        const d = s[i + 1] || "";
        if (d === "(") [open, end] = ["\\(", "\\)"];
        else if (d === "[") [open, end] = ["\\[", "\\]"];
        else {
          text += d === "$" ? "$" : c + d;
          i += 2;
          continue;
        }
      } else if (c === "$") {
        if (s[i + 1] === "$") open = end = "$$";
        else if (s[i + 1] && !/\s/.test(s[i + 1])) open = end = "$";
      }
      if (!open) {
        text += c;
        i++;
        continue;
      }
      const j = close(s, i + open.length, end);
      const tex = j < 0 ? "" : s.slice(i + open.length, j);
      if (
        !tex.trim() ||
        count >= limits.count ||
        total + tex.length > limits.total
      ) {
        text += open;
        i += open.length;
        continue;
      }
      if (text) parts.push(text);
      text = "";
      count++;
      total += tex.length;
      parts.push({
        tex,
        display: open === "$$" || open === "\\[",
        source: s.slice(i, j + end.length),
      });
      i = j + end.length;
    }
    if (text) parts.push(text);
    return parts;
  }
  return { split, options, limits };
})();
