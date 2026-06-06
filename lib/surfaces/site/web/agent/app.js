// Agent console: thin wrappers over the catalog tool endpoints. Kept dependency-
// free so the served asset is exactly what ships in dist/agent.

async function callTool(name, body) {
  const res = await fetch(`/api/tools/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, data: text };
  }
}

function render(outputEl, result) {
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify(result.data, null, 2);
  outputEl.replaceChildren(pre);
}

const listForm = document.getElementById("list-form");
listForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const category = new FormData(listForm).get("category");
  const result = await callTool("list_surfaces", category ? { category } : {});
  render(document.getElementById("list-output"), result);
});

const getForm = document.getElementById("get-form");
getForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const pattern_id = new FormData(getForm).get("pattern_id");
  const result = await callTool("get_surface", { pattern_id });
  render(document.getElementById("get-output"), result);
});
