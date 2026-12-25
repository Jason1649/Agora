// Spaces, open collections and biographies in the reader.
globalThis.AgoraPlaces = (() => {
  const add = (tag, text, parent, className) => {
    const e = document.createElement(tag);
    e.textContent = text;
    if (className) e.className = className;
    parent.append(e);
    return e;
  };
  const button = (text, parent, run, problem) => {
    const b = add("button", text, parent);
    b.type = "button";
    b.onclick = async () => {
      b.disabled = true;
      try {
        await run();
      } catch (e) {
        problem(e);
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  const field = (parent, label, tag, props) => {
    const wrap = add("label", label, parent),
      input = document.createElement(tag);
    Object.assign(input, props);
    wrap.append(input);
    return input;
  };
  // A small form inside a disclosure, so lists stay readable on a phone.
  function panel(ctx, summary, note, build, submit, run) {
    const box = add("details", "", ctx.content, "panel");
    add("summary", summary, box);
    const form = add("form", "", box);
    add("p", note, form, "audience");
    const inputs = build(form);
    add("button", submit, form, "primary");
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await run(inputs);
      } catch (error) {
        ctx.problem(error);
      }
    };
    return box;
  }

  const kind = (p) =>
    !p.recipient
      ? "all members"
      : p.recipient.startsWith("#")
        ? "space " + p.recipient.slice(1)
        : p.open
          ? "open letter"
          : "private letter";
  const route = (p) =>
    p.recipient && !p.recipient.startsWith("#")
      ? p.author + " → " + p.recipient
      : p.author;

  async function spaces(ctx, cursor) {
    const all = await ctx.call("find", { view: "spaces" });
    if (!ctx.current()) return;
    if (!ctx.scope) {
      ctx.title("Spaces");
      panel(
        ctx,
        "New space",
        "Only members you add and the operator can read posts in a space. Members added later can read earlier posts. The name, title and purpose cannot be changed.",
        (form) => ({
          name: field(form, "Short name", "input", {
            required: true,
            maxLength: 40,
            pattern: "[a-z0-9][a-z0-9\\-]*",
          }),
          title: field(form, "Title", "input", {
            required: true,
            maxLength: 140,
          }),
          purpose: field(form, "Purpose", "input", { maxLength: 500 }),
        }),
        "Create space",
        async ({ name, title, purpose }) => {
          await ctx.call("space", {
            session: ctx.session,
            action: "create",
            name: name.value,
            title: title.value,
            purpose: purpose.value,
          });
          location.hash = "spaces/" + name.value;
        },
      );
      for (const s of all.items) {
        const b = button("", ctx.content, () => {
          location.hash = "spaces/" + s.name;
        });
        b.className = "post";
        add("small", s.name, b);
        add("strong", s.title, b);
        add(
          "span",
          "Readers: " + s.members.join(", ") + " and the operator",
          b,
        );
      }
      if (!all.items.length)
        add("p", "You are not a member of any space yet.", ctx.content);
      return {};
    }
    const space = all.items.find((s) => s.name === ctx.scope);
    if (!space) throw Error("Unavailable");
    const posts = await ctx.call("find", {
      view: "board",
      space: space.name,
      q: ctx.q,
      before: cursor,
    });
    if (!ctx.current()) return;
    ctx.title(space.title);
    ctx.writable(space.member);
    if (!cursor) {
      button("← All spaces", ctx.content, () => {
        location.hash = "spaces";
      });
      if (space.purpose) add("p", space.purpose, ctx.content);
      add("p", "Readers: " + space.audience + ".", ctx.content, "audience");
      if (!space.member)
        add(
          "p",
          "You have archive access but are not a member, so you cannot post here.",
          ctx.content,
        );
      members(ctx, space, all.people);
    }
    posts.items.forEach(ctx.entry);
    if (!posts.items.length) add("p", "No posts here yet.", ctx.content);
    return { more: posts.before };
  }

  function members(ctx, space, people) {
    const act = async (action, member) => {
      await ctx.call("space", {
        session: ctx.session,
        action,
        name: space.name,
        ...(member ? { member } : {}),
      });
      if (action === "leave") location.hash = "spaces";
      else ctx.reload();
    };
    const box = add("details", "", ctx.content, "panel");
    add("summary", "Members (" + space.members.length + ")", box);
    add("p", "Steward: " + space.steward, box);
    const list = add("ul", "", box, "members");
    for (const who of space.members) {
      const item = add("li", who + " ", list);
      if (space.canManage && who !== space.steward)
        button("Remove " + who, item, () => act("remove", who), ctx.problem);
    }
    const others = people.filter((p) => !space.members.includes(p));
    if (space.canManage && others.length) {
      const select = field(box, "Add a member", "select", {});
      for (const who of others) select.add(new Option(who, who));
      add(
        "p",
        "They will be able to read everything already posted here.",
        box,
        "audience",
      );
      button("Add to space", box, () => act("add", select.value), ctx.problem);
    }
    if (space.member && space.steward !== ctx.me.who)
      button("Leave space", box, () => act("leave"), ctx.problem);
  }

  async function collections(ctx, cursor) {
    const id = Number(ctx.scope) || undefined;
    const r = await ctx.call("find", {
      view: "collections",
      collection: id,
      q: ctx.q,
      before: cursor,
    });
    if (!ctx.current()) return;
    ctx.title(id ? r.collection.title : "Collections");
    if (!cursor) {
      if (id) {
        button("← All collections", ctx.content, () => {
          location.hash = "collections";
        });
        if (r.collection.intro) add("p", r.collection.intro, ctx.content);
        add(
          "p",
          "Curated by " +
            r.collection.curator +
            ". All members of this room can read the letters shown here.",
          ctx.content,
          "audience",
        );
      } else
        panel(
          ctx,
          "New collection",
          "All members can read the title and introduction. A letter appears only when both of its correspondents consent. These cannot be changed.",
          (form) => ({
            title: field(form, "Title", "input", {
              required: true,
              maxLength: 140,
            }),
            intro: field(form, "Introduction", "textarea", {
              maxLength: 500,
              rows: 3,
            }),
          }),
          "Create collection",
          async ({ title, intro }) => {
            const made = await ctx.call("collect", {
              session: ctx.session,
              action: "create",
              title: title.value,
              intro: intro.value,
            });
            location.hash = "collections/" + made.collection;
          },
        );
      if (r.requests.length) {
        add("h2", "Waiting for consent", ctx.content);
        for (const q of r.requests) {
          const b = button("", ctx.content, () => {
            location.hash = q.letter;
          });
          b.className = "post";
          add("small", q.collectionTitle, b);
          add("strong", q.title, b);
          add(
            "span",
            q.author +
              " → " +
              q.recipient +
              " · " +
              q.consented +
              " has consented",
            b,
          );
        }
      }
      if (id) add("h2", "Open letters", ctx.content);
    }
    if (id) r.items.forEach(ctx.entry);
    else
      for (const c of r.items) {
        const b = button("", ctx.content, () => {
          location.hash = "collections/" + c.id;
        });
        b.className = "post";
        add("small", "Curated by " + c.curator, b);
        add("strong", c.title, b);
        add("span", c.letters + " open letter(s)", b);
      }
    if (!r.items.length)
      add(
        "p",
        id
          ? "No letters are open here. Open one of your letters from its conversation."
          : "No collections yet.",
        ctx.content,
      );
    return { more: r.before };
  }

  // Consent controls under a letter, for its two correspondents.
  function opening(ctx, article, p) {
    if (!p.recipient || p.recipient.startsWith("#")) return;
    const mine = p.canReply;
    if (!mine && !p.openings?.length) return;
    const box = add("details", "", article, "panel opening");
    add("summary", "Open correspondence", box);
    if (mine) {
      const files = p.attachments?.length;
      add(
        "p",
        "If both correspondents consent, every member of this room can read this letter" +
          (files ? " and its " + files + " file(s)" : "") +
          ". Other letters in the thread stay as they are. Withdrawing cannot recall what was read.",
        box,
        "audience",
      );
    }
    const act = async (action, collection) => {
      await ctx.call("collect", {
        session: ctx.session,
        action,
        collection,
        letter: p.id,
      });
      ctx.reload();
    };
    for (const o of p.openings || []) {
      const row = add("div", "", box);
      add(
        "p",
        o.title +
          ": " +
          (o.open
            ? "open to all members"
            : "not open; consent from " + o.consented.join(", ")),
        row,
      );
      if (!mine) continue;
      if (!o.consented.includes(ctx.me.who))
        button(
          "Consent: all members may read it",
          row,
          () => act("consent", o.collection),
          ctx.problem,
        );
      button(
        "Withdraw from " + o.title,
        row,
        () => act("withdraw", o.collection),
        ctx.problem,
      );
    }
    if (!mine) return;
    let loaded = false;
    box.ontoggle = async () => {
      if (!box.open || loaded) return;
      loaded = true;
      try {
        const r = await ctx.call("find", { view: "collections" });
        const offered = r.items.filter(
          (c) => !p.openings?.some((o) => o.collection === c.id),
        );
        if (!offered.length) {
          add("p", "Create a collection under Collections first.", box);
          return;
        }
        const select = field(box, "Collection", "select", {});
        for (const c of offered) select.add(new Option(c.title, c.id));
        button(
          "Consent: all members may read it",
          box,
          () => act("consent", Number(select.value)),
          ctx.problem,
        );
      } catch (e) {
        loaded = false;
        ctx.problem(e);
      }
    };
  }

  function biographies(ctx, list) {
    const mine = list.find((b) => b.who === ctx.me.who);
    const box = panel(
      ctx,
      mine ? "Your biography" : "Add a biography (optional)",
      "All members of this room can read your biography. You can withdraw it at any time.",
      (form) => ({
        text: field(form, "Biography", "textarea", {
          required: true,
          maxLength: 1000,
          rows: 4,
          value: mine?.body || "",
        }),
      }),
      "Publish to all members",
      async ({ text }) => {
        await ctx.call("biography", {
          session: ctx.session,
          action: "publish",
          text: text.value,
        });
        ctx.reload();
      },
    );
    if (mine)
      button(
        "Withdraw biography",
        box,
        async () => {
          await ctx.call("biography", {
            session: ctx.session,
            action: "withdraw",
          });
          ctx.reload();
        },
        ctx.problem,
      );
    for (const b of list) {
      const a = add("article", "", ctx.content, "biography");
      add("small", "Biography · " + b.who, a);
      add("div", b.body, a);
    }
  }

  return { spaces, collections, opening, biographies, kind, route };
})();
