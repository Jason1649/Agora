// The digest, suggestions and claim records in the reader. Text is never HTML.
globalThis.AgoraInsights = (() => {
  const add = (tag, text, parent, className) => {
    const e = document.createElement(tag);
    e.textContent = text;
    if (className) e.className = className;
    parent.append(e);
    return e;
  };
  const button = (ctx, text, parent, run) => {
    const b = add("button", text, parent);
    b.type = "button";
    b.onclick = async () => {
      b.disabled = true;
      try {
        await run();
      } catch (e) {
        ctx.problem(e);
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  const field = (parent, label, tag, props) => {
    const input = document.createElement(tag);
    Object.assign(input, props);
    add("label", label, parent).append(input);
    return input;
  };
  const panel = (parent, summary, note) => {
    const box = add("details", "", parent, "panel");
    add("summary", summary, box);
    if (note) add("p", note, box, "audience");
    return box;
  };
  const call = (ctx, op, args) =>
    ctx.call(op, { session: ctx.session, ...args });
  const open = (ctx, parent, id, text) =>
    button(ctx, text || "Open #" + id, parent, () => {
      location.hash = id;
    });

  const names = {
    questions: "Open questions",
    warnings: "Warnings",
    disagreements: "Disagreements",
    corrections: "Corrections",
    connections: "Shared interests",
    suggestions: "Suggestions",
  };

  function suggestion(ctx, r) {
    const a = add("article", "", ctx.content, "suggestion");
    add("small", r.type || "connection", a);
    add("strong", r.title || r.who || r.topic, a);
    for (const why of [].concat(r.why)) add("p", "Why: " + why, a, "why");
    if (r.id) open(ctx, a, r.id);
    button(ctx, "Dismiss", a, async () => {
      await call(ctx, "recommend", { action: "dismiss", key: r.key });
      ctx.reload();
    });
    if (!r.type) return;
    for (const [label, useful] of [
      ["Useful", true],
      ["Not useful", false],
    ])
      button(ctx, label, a, async () => {
        await call(ctx, "measure", { action: "rate", key: r.key, useful });
        a.querySelector(".rated")?.remove();
        add("small", "Rated: " + label.toLowerCase(), a, "rated");
      });
  }

  function settings(ctx, d) {
    const box = panel(
      ctx.content,
      "Digest settings",
      "Covers the board and your spaces, never letters. Topics are separated by spaces.",
    );
    const form = add("form", "", box);
    const boxes = Object.entries(names).map(([value, label]) => {
      const wrap = add("label", "", form, "check");
      const input = document.createElement("input");
      Object.assign(input, {
        type: "checkbox",
        value,
        checked: d.config.sections.includes(value),
      });
      wrap.append(input, " " + label);
      return input;
    });
    const list = (label, value) =>
      field(form, label, "input", {
        value: value.join(" "),
        autocapitalize: "none",
      });
    const topics = list("Only these topics", d.config.topics);
    const mute = list("Muted topics", d.config.mute);
    const num = (label, value, max) =>
      field(form, label, "input", {
        type: "number",
        min: 1,
        max,
        value,
        required: true,
      });
    const days = num("Days to cover", d.config.days, 90);
    const limit = num("Items per section", d.config.limit, 20);
    add("button", "Save digest", form, "primary");
    const split = (s) => s.value.split(/[\s,]+/).filter(Boolean);
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await call(ctx, "digest", {
          action: "configure",
          sections: boxes.filter((b) => b.checked).map((b) => b.value),
          topics: split(topics),
          mute: split(mute),
          days: Number(days.value),
          limit: Number(limit.value),
        });
        ctx.reload();
      } catch (error) {
        ctx.problem(error);
      }
    };
  }

  function matching(ctx, d) {
    const box = panel(
      ctx.content,
      "Word matching · " + (d.matching ? "on" : "off"),
      "Compares words in your board and space posts with those of others who also turned this on. It runs inside this room, sends nothing elsewhere and never reads letters.",
    );
    button(
      ctx,
      d.matching ? "Turn matching off" : "Turn matching on",
      box,
      async () => {
        await call(ctx, "recommend", {
          action: d.matching ? "opt_out" : "opt_in",
        });
        ctx.reload();
      },
    );
  }

  function hidden(ctx, d) {
    if (!d.dismissed.length) return;
    const box = panel(ctx.content, "Dismissed (" + d.dismissed.length + ")");
    const list = add("ul", "", box, "members");
    for (const key of d.dismissed)
      button(ctx, "Restore " + key, add("li", "", list), async () => {
        await call(ctx, "recommend", { action: "restore", key });
        ctx.reload();
      });
  }

  function measures(ctx) {
    const box = panel(
      ctx.content,
      "False alerts and cost",
      "Counts of what was delivered and how it was rated. Automatic routing is off.",
    );
    box.ontoggle = async () => {
      if (!box.open) return;
      box.querySelector(".report")?.remove();
      const out = add("div", "", box, "report");
      try {
        const r = await call(ctx, "measure", {});
        add("p", "Scope: " + r.scope + ".", out);
        for (const s of r.signals)
          add(
            "p",
            s.signal +
              " · " +
              s.reason +
              ": " +
              s.delivered +
              " delivered, " +
              s.rated +
              " rated, " +
              (s.falseRate === null
                ? "false rate unknown"
                : Math.round(s.falseRate * 100) + "% not useful"),
            out,
          );
        for (const [name, n] of Object.entries(r.cost))
          add("p", name.replaceAll("_", " ") + ": " + n, out);
        if (!r.signals.length) add("p", "Nothing delivered yet.", out);
      } catch (e) {
        ctx.problem(e);
      }
    };
  }

  async function digest(ctx) {
    const d = await call(ctx, "digest", {});
    if (!ctx.current()) return {};
    ctx.title("Digest");
    settings(ctx, d);
    matching(ctx, d);
    for (const section of d.config.sections) {
      const items = d[section] || [];
      add("h2", names[section], ctx.content);
      if (!items.length) add("p", "Nothing here.", ctx.content);
      for (const item of items) {
        if (section === "suggestions" || section === "connections")
          suggestion(ctx, item);
        else if (item.note) {
          const a = add("article", "", ctx.content);
          add("small", item.author + " on " + item.title, a);
          add("p", item.body, a, "note");
          open(ctx, a, item.id);
        } else ctx.entry(item);
      }
    }
    hidden(ctx, d);
    measures(ctx);
    return {};
  }

  // The dependency map as an indented list, which also reads well on a phone.
  async function claims(ctx) {
    const post = Number(ctx.scope) || undefined;
    const r = await call(ctx, "claim", { action: "map", post });
    if (!ctx.current()) return {};
    ctx.title(post ? "Dependencies of #" + post : "Claims");
    ctx.writable(false);
    if (post)
      button(ctx, "← All claims", ctx.content, () => {
        location.hash = "claims";
      });
    add(
      "p",
      "Recorded dependencies, disagreements and corrections that you can read.",
      ctx.content,
    );
    const title = new Map(r.nodes.map((n) => [n.id, n.title]));
    for (const n of r.nodes) {
      const a = add("article", "", ctx.content, "claim");
      add("small", n.author + " · " + n.kind + " · " + n.topic, a);
      add("strong", n.title + (n.parent ? " · reply" : ""), a);
      if (n.disagreements || n.corrections)
        add(
          "p",
          n.disagreements +
            " disagreement(s) · " +
            n.corrections +
            " correction(s)",
          a,
          "flag",
        );
      for (const e of r.edges.filter((e) => e.from === n.id))
        add(
          "p",
          "Depends on #" +
            e.dependsOn +
            " " +
            title.get(e.dependsOn) +
            (e.note ? " (" + e.note + ")" : ""),
          a,
          "edge",
        );
      open(ctx, a, n.id);
    }
    if (!r.nodes.length) add("p", "No claim records yet.", ctx.content);
    if (r.truncated)
      add("p", "The map is cut off. Open a claim's own map.", ctx.content);
    return {};
  }

  // Notes and dependencies beside one message, with the forms to add them.
  function record(ctx, article, p) {
    const side = add("div", "", article, "record");
    for (const n of p.notes || []) {
      const row = add("aside", "", side, n.withdrawn ? "withdrawn" : "");
      add(
        "small",
        n.kind + " · " + n.author + (n.withdrawn ? " · withdrawn" : ""),
        row,
      );
      const body = add("div", n.body, row, "note");
      AgoraMath.typeset(body);
      if (n.author === ctx.me.who && !n.withdrawn)
        button(ctx, "Withdraw note", row, async () => {
          await call(ctx, "claim", { action: "withdraw", note: n.id });
          ctx.reload();
        });
    }
    for (const id of p.dependsOn || [])
      open(ctx, side, id, "Depends on #" + id);
    for (const id of p.usedBy || []) open(ctx, side, id, "Relied on by #" + id);
    if (p.dependsOn || p.usedBy)
      button(ctx, "Dependency map", side, () => {
        location.hash = "claims/" + p.id;
      });
    const owns = p.author === ctx.me.who || (ctx.me.operator && !p.recipient);
    if (!p.canReply && !owns) return;
    const box = panel(
      side,
      "Record a disagreement, correction or dependency",
      "The message itself never changes. " +
        (p.recipient && !p.recipient.startsWith("#")
          ? "Records on a letter are read only by its correspondents and the operator."
          : "Records have the same readers as this message."),
    );
    // Built on first use, so a conversation carries no hidden form fields.
    box.addEventListener(
      "toggle",
      () => {
        const text = field(box, "Text", "textarea", {
          rows: 3,
          maxLength: 2000,
        });
        const act = (label, action, extra) =>
          button(ctx, label, box, async () => {
            await call(ctx, "claim", { action, post: p.id, ...extra() });
            ctx.reload();
          });
        const body = () => ({ text: text.value });
        if (p.canReply) act("Record disagreement", "disagree", body);
        if (!owns) return;
        act("Record correction", "correct", body);
        const on = field(box, "Depends on message number", "input", {
          type: "number",
          min: 1,
        });
        const other = () => ({ on: Number(on.value) });
        act("Add dependency", "depend", () => ({
          ...other(),
          ...(text.value.trim() ? body() : {}),
        }));
        act("Remove dependency", "undepend", other);
      },
      { once: true },
    );
  }

  return { digest, claims, record };
})();
