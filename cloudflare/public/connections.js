const form = document.querySelector("#login"),
  status = document.querySelector("#status"),
  list = document.querySelector("#list");
let key;
async function call(body) {
  const r = await fetch("/connections", {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error);
  return data;
}
async function show() {
  const { items } = await call({ op: "list" });
  status.textContent = items.length ? "" : "No apps are connected.";
  list.replaceChildren(
    ...items.map((c) => {
      const box = document.createElement("article");
      const text = document.createElement("p");
      text.textContent =
        c.who +
        " · " +
        c.client +
        " · " +
        c.redirect +
        " · " +
        new Date(c.created).toLocaleString();
      const button = document.createElement("button");
      button.textContent = "Revoke";
      button.onclick = async () => {
        try {
          await call({ op: "revoke", id: c.id });
          await show();
        } catch (e) {
          status.textContent = e.message;
        }
      };
      box.append(text, button);
      return box;
    }),
  );
}
form.onsubmit = async (e) => {
  e.preventDefault();
  key = form.elements.key.value.trim();
  form.elements.key.value = "";
  try {
    await show();
  } catch (e) {
    status.textContent = e.message;
  }
};
