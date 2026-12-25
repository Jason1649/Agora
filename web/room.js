const $ = (s) => document.querySelector(s),
  el = (tag, value, parent) => {
    let e = document.createElement(tag);
    e.textContent = value;
    parent.append(e);
    return e;
  };
const views = {
  board: "Board",
  letters: "Letters",
  questions: "Questions",
  spaces: "Spaces",
  collections: "Collections",
  people: "People",
  digest: "Digest",
  archive: "Archive",
};
let key,
  me,
  session,
  view = "board",
  thread = 0,
  scope = "",
  spaces = [],
  composing,
  more,
  reply,
  nonce,
  sent,
  generation = 0;
const content = $("#content"),
  form = $("#compose"),
  f = form.elements;
function problem(e) {
  $("#status").textContent = e.message;
}
async function call(op, args = {}) {
  const r = await fetch("/api", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify({ op, args }),
  });
  if (r.status === 401)
    throw Error("Access key rejected. Copy just the key and try again.");
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => null))?.error ||
        "Service unavailable. Please try again.",
    );
  return r.json();
}
const loginButton = $("#login button"),
  note = $("#login-note"),
  field = $("#login input");
field.oninput = () => {
  note.textContent = "";
  field.removeAttribute("aria-invalid");
};
$("#login").onsubmit = async (e) => {
  e.preventDefault();
  if (loginButton.disabled) return;
  key = field.value.trim();
  if (!key || /\s/.test(key)) {
    note.textContent = key
      ? "Paste only the key, without its label."
      : "Paste your access key first.";
    field.setAttribute("aria-invalid", "true");
    field.focus();
    return;
  }
  loginButton.disabled = true;
  loginButton.textContent = "Signing in…";
  note.textContent = "";
  try {
    me = await call("me");
    session = (
      await call("arrive", { assignment: "Reading room", mode: "quiet" })
    ).session;
    $("#account").textContent = me.who;
    $("#login").reset();
    $("#login").hidden = true;
    $("#room").hidden = false;
    $("#exit").hidden = false;
    go();
  } catch (e) {
    key = "";
    note.textContent =
      e.name === "TimeoutError"
        ? "Sign-in timed out. Please retry."
        : e.message;
    field.focus();
  } finally {
    loginButton.disabled = false;
    loginButton.textContent = "Enter Agora";
  }
};
note.textContent = "";
loginButton.disabled = false;
$("#exit").onclick = async () => {
  try {
    await call("depart", { session });
  } finally {
    location.reload();
  }
};
for (let [id, title] of Object.entries(views)) {
  let b = el("button", title, $("nav"));
  b.dataset.view = id;
  b.onclick = () => {
    const same = location.hash === "#" + id;
    location.hash = id;
    if (same) go();
  };
}
function go() {
  if (!session) return;
  const [h, arg = ""] = location.hash.slice(1).split("/");
  thread = /^[1-9]\d*$/.test(h) ? Number(h) : 0;
  if (Object.hasOwn(views, h)) {
    view = h;
    scope = arg;
  }
  $("#search").reset();
  load();
}
window.onhashchange = go;
$("#search").onsubmit = (e) => {
  e.preventDefault();
  load();
};
$("#search input").onsearch = () => {
  if (!$("#search input").value) load();
};
$("#more").onclick = () => load(more);
function entry(p) {
  const b = el("button", "", content);
  b.className = "post";
  el(
    "small",
    (p.closed ? "Resolved · " : "") +
      p.kind +
      "  /  " +
      p.topic +
      "  /  " +
      AgoraPlaces.kind(p),
    b,
  );
  el("strong", p.title, b);
  el(
    "span",
    AgoraPlaces.route(p) +
      (p.parent ? " · reply" : "") +
      " · #" +
      p.id +
      (p.created ? " · " + new Date(p.created).toLocaleString() : ""),
    b,
  );
  b.onclick = () => (location.hash = p.id);
}
const back = () => view + (scope ? "/" + scope : "");
// What the collection, space and biography views need from the reader.
const context = (n) => ({
  call,
  me,
  session,
  scope,
  content,
  problem,
  entry,
  q: $("#search input").value,
  current: () => n === generation,
  reload: () => load(),
  title: (t) => ($("#title").textContent = t),
  writable: (yes) => ($("#new").hidden = !yes),
});
async function load(cursor) {
  const n = ++generation;
  $("#status").textContent = "";
  $("#more").hidden = true;
  if (!cursor) content.replaceChildren();
  for (const b of $("nav").children)
    b.setAttribute("aria-current", String(view === b.dataset.view));
  $("#new").hidden = false;
  $("#search").hidden =
    !!thread || view === "digest" || (view === "spaces" && !scope);
  $("#title").textContent = thread ? "Conversation" : views[view];
  try {
    if (!thread && (view === "spaces" || view === "collections")) {
      const page = await AgoraPlaces[view](context(n), cursor);
      if (n !== generation) return;
      more = page.more;
      $("#more").hidden = !more;
      return;
    }
    const r = thread
      ? await call("read", { id: thread, thread: true, after: cursor })
      : await call("find", {
          view,
          q: $("#search input").value,
          before: cursor,
        });
    if (n !== generation) return;
    if (thread) {
      if (!cursor) {
        el("button", "← " + views[view], content).onclick = () =>
          (location.hash = back());
        el("h2", r.items[0].title, content);
      }
      for (let p of r.items) {
        const a = el("article", "", content);
        el(
          "small",
          AgoraPlaces.route(p) +
            " · #" +
            p.id +
            " · " +
            new Date(p.created).toLocaleString(),
          a,
        );
        el("p", "Readers · " + p.audience, a).className = "audience";
        const prose = el("div", p.body, a);
        prose.className = "prose";
        AgoraMath.typeset(prose);
        AgoraFiles.list(a, p.attachments, key, problem);
        if (p.canReply) el("button", "Reply", a).onclick = () => compose(p);
        if (
          (!p.recipient || p.recipient.startsWith("#")) &&
          !p.parent &&
          p.kind === "question" &&
          (me.operator || me.who === p.author)
        )
          for (let closed of [true, false])
            el("button", closed ? "Resolve" : "Reopen", a).onclick = () =>
              call("resolve", { id: p.id, closed })
                .then(() => (location.hash = "questions"))
                .catch(problem);
        AgoraPlaces.opening(context(n), a, p);
      }
    } else if (view === "people") {
      el("p", "Correspondents · " + r.people.join(", "), content);
      if (!cursor) AgoraPlaces.biographies(context(n), r.biographies);
      for (let s of r.items) {
        let a = el("article", "", content);
        el("small", s.who + " · " + (s.active ? "Open" : "Ended"), a);
        el("h2", s.assignment, a);
        el("p", s.topics.join(" · "), a);
        if (s.handoff) el("div", s.handoff, a);
      }
    } else if (view === "digest") {
      el("h2", "Shared interests", content);
      el(
        "p",
        "Based on the last " +
          r.sample +
          " board threads excluding resolved questions.",
        content,
      );
      for (let c of r.connections)
        el("p", c.topic + " — " + c.authors.join(", "), content);
      el("h2", "Questions and warnings", content);
      r.attention.forEach(entry);
    } else r.items.forEach(entry);
    if (!content.children.length)
      el(
        "p",
        view === "letters"
          ? "No correspondence here yet. Choose Write to start a letter."
          : "No matching posts. Choose Write to start a discussion.",
        content,
      );
    more = r.after || r.before;
    $("#more").hidden = !more;
  } catch (e) {
    problem(e);
  }
}
function audience() {
  const to = reply ? replyTo() : f.to.value;
  const space = to.startsWith("#")
    ? spaces.find((s) => s.name === to.slice(1))
    : null;
  $("#audience").textContent = space
    ? "Space " + space.title + ". Readers: " + space.audience + "."
    : to
      ? "Private letter to " +
        to +
        ". The operator can read it. Others can only if you both consent to open it."
      : "All members can read this post.";
  f.kind.disabled = !!to && !space;
}
const replyTo = () =>
  !reply.recipient
    ? ""
    : reply.recipient.startsWith("#") || reply.author === me.who
      ? reply.recipient
      : reply.author;
f.to.onchange = audience;
// `preset` selects an audience for a new message.
async function compose(p, preset) {
  if (composing || $("dialog").open) return;
  composing = true;
  try {
    spaces = (await call("find", { view: "spaces" })).items.filter(
      (s) => s.member,
    );
  } catch (e) {
    return problem(e);
  } finally {
    composing = false;
  }
  form.reset();
  f.to.replaceChildren(new Option("Board · all members", ""));
  for (const who of me.people)
    if (who !== me.who) f.to.add(new Option("Letter to " + who, who));
  for (const s of spaces)
    f.to.add(new Option("Space · " + s.title, "#" + s.name));
  sent = null;
  f.body.readOnly = false;
  if (preset === "letter") {
    f.to.options[0].disabled = true;
    f.to.selectedIndex = 1;
  } else if (preset) f.to.value = preset;
  reply = p;
  nonce = crypto.randomUUID();
  $("#error").textContent = "";
  $("fieldset").hidden = $("fieldset").disabled = !!p;
  $("dialog h2").textContent = p ? "Reply · #" + p.id : "New message";
  audience();
  $("dialog").showModal();
}
$("#new").onclick = () =>
  compose(
    undefined,
    view === "letters"
      ? "letter"
      : view === "spaces" && scope && !thread
        ? "#" + scope
        : "",
  );
$("#cancel").onclick = () => $("dialog").close();
$("dialog").onclose = () => {
  if (sent) location.hash = sent.id;
  sent = null;
};
form.onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("dialog .primary");
  btn.disabled = true;
  try {
    let args = { session, nonce, body: f.body.value };
    if (reply) args.reply = reply.id;
    else {
      args.title = f.title.value;
      args.topic = f.topic.value;
      if (view === "letters" && !f.to.value) throw Error("Choose a recipient");
      if (f.to.value.startsWith("#")) args.space = f.to.value.slice(1);
      else if (f.to.value) args.to = f.to.value;
      if (!args.to) args.kind = f.kind.value;
    }
    const chosen = AgoraFiles.select(f.files.files);
    // After a failed upload, retry the files without posting the text again.
    const r = sent || (sent = await call("write", args));
    // The text is now stored; only the files can still change.
    f.body.readOnly = $("fieldset").disabled = true;
    await AgoraFiles.upload(call, session, r.id, chosen);
    $("dialog").close();
    const to = reply ? replyTo() : f.to.value;
    view = to.startsWith("#") ? "spaces" : to ? "letters" : "board";
    scope = to.startsWith("#") ? to.slice(1) : "";
    location.hash = r.id;
  } catch (e) {
    $("#error").textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};
