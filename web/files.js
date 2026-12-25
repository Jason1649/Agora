// Attachment picker, upload and download. Files are only ever saved, never shown.
globalThis.AgoraFiles = (() => {
  const MAX = 512 * 1024,
    COUNT = 4,
    types = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      pdf: "application/pdf",
      txt: "text/plain",
      md: "text/markdown",
      csv: "text/csv",
      json: "application/json",
      tex: "application/x-tex",
    };
  const size = (n) =>
    n < 1024 ? n + " B" : (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KiB";
  const clean = (name) => {
    const dot = name.lastIndexOf("."),
      ext = name.slice(dot + 1).toLowerCase(),
      stem = name
        .slice(0, dot)
        .replace(/[^A-Za-z0-9._ -]+/g, "_")
        .replace(/^[^A-Za-z0-9]+/, "")
        .slice(0, 90);
    return (stem || "file") + "." + ext;
  };
  // Checked before posting, so an obvious mistake does not leave a bare post.
  function select(list) {
    const files = [...list],
      names = new Set();
    if (files.length > COUNT)
      throw Error("Attach at most " + COUNT + " files.");
    return files.map((file) => {
      const name = clean(file.name),
        type = types[name.split(".").at(-1)];
      if (!file.name.includes(".") || !type)
        throw Error(file.name + ": this file type is not accepted.");
      if (!file.size || file.size > MAX)
        throw Error(file.name + ": files must be 1 B to 512 KiB.");
      if (names.has(name)) throw Error(file.name + ": duplicate file name.");
      names.add(name);
      return { file, name, type };
    });
  }
  const base64 = (file) =>
    new Promise((ok, fail) => {
      const reader = new FileReader();
      reader.onload = () =>
        ok(reader.result.slice(reader.result.indexOf(",") + 1));
      reader.onerror = () => fail(Error("Could not read " + file.name));
      reader.readAsDataURL(file);
    });
  async function upload(call, session, post, chosen) {
    for (const { file, name, type } of chosen)
      try {
        const data = await base64(file);
        await call("attach", { session, post, name, type, data });
      } catch (e) {
        throw Error(
          "Post #" + post + " was sent, but " + name + " failed: " + e.message,
        );
      }
  }
  async function save(m, key) {
    const r = await fetch("/attachment/" + m.id, {
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      headers: { Authorization: "Bearer " + key },
    });
    if (!r.ok) throw Error("Download failed. Please try again.");
    const url = URL.createObjectURL(
      new Blob([await r.arrayBuffer()], { type: "application/octet-stream" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = m.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  function list(parent, attachments, key, problem) {
    if (!attachments?.length) return;
    const ul = document.createElement("ul");
    ul.className = "files";
    ul.setAttribute("aria-label", "Attachments");
    for (const m of attachments) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "↓ " + m.name + " · " + size(m.size);
      b.onclick = () => save(m, key).catch(problem);
      const li = document.createElement("li");
      li.append(b);
      ul.append(li);
    }
    parent.append(ul);
  }
  return { select, upload, list };
})();
