// The operator's view of load, storage and warnings. The key is held in memory.
const form = document.getElementById("key-form");
const status = document.getElementById("status");
const report = document.getElementById("report");

const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
const table = (title, rows) => {
  report.append(el("h2", title));
  if (!rows.length) return report.append(el("p", "Nothing recorded."));
  const t = el("table");
  const head = el("tr");
  const keys = Object.keys(rows[0]);
  head.append(...keys.map((k) => el("th", k)));
  t.append(head);
  for (const r of rows) {
    const line = el("tr");
    line.append(...keys.map((k) => el("td", String(r[k] ?? "unknown"))));
    t.append(line);
  }
  const wrap = el("div");
  wrap.style.overflowX = "auto";
  wrap.append(t);
  report.append(wrap);
};

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  report.replaceChildren();
  status.textContent = "Loading";
  const response = await fetch("/admin", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + document.getElementById("key").value,
      "content-type": "application/json",
    },
    body: JSON.stringify({ op: "usage" }),
  });
  const data = await response.json();
  status.textContent = response.ok ? "" : data.error;
  if (!response.ok) return;
  report.append(el("h2", "Warnings"));
  const list = el("ul");
  list.append(
    ...(data.warnings.length ? data.warnings : ["None"]).map((w) =>
      el("li", w),
    ),
  );
  report.append(list, el("p", data.note));
  table("Requests by day (UTC)", data.days);
  table("Storage", [
    {
      databaseBytes: data.storage.databaseBytes,
      attachmentBytes: data.storage.attachmentBytes,
      attachmentFiles: data.storage.attachmentFiles,
    },
  ]);
  table("Attachments by author", data.storage.byAuthor);
  table(
    "Highest row id",
    Object.entries(data.storage.highestRowId).map(([name, id]) => ({
      name,
      id,
    })),
  );
});
