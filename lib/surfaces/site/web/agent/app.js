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

function showJson(outputEl, result) {
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify(result.data, null, 2);
  if (!result.ok) pre.style.borderLeft = "3px solid #a11";
  outputEl.replaceChildren(pre);
}

// List surfaces form
const listForm = document.getElementById("list-form");
listForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const category = new FormData(listForm).get("category");
  const result = await callTool("list_surfaces", category ? { category } : {});
  showJson(document.getElementById("list-output"), result);
});

// Get surface form
const getForm = document.getElementById("get-form");
getForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const pattern_id = new FormData(getForm).get("pattern_id");
  const result = await callTool("get_surface", { pattern_id });
  showJson(document.getElementById("get-output"), result);
});

// Load catalog table on boot
(async function loadCatalog() {
  const output = document.getElementById("catalog-output");
  if (!output) return;
  try {
    const res = await fetch("/api/surfaces");
    const surfaces = await res.json();
    if (!Array.isArray(surfaces) || surfaces.length === 0) {
      output.innerHTML = '<p class="muted">No surfaces registered.</p>';
      return;
    }
    const rows = surfaces
      .map(
        (s) =>
          "<tr><td><code>" + esc(s.pattern_id) + "</code></td><td>" +
          esc(s.category) + "</td><td>" + esc(s.description) + "</td><td>" +
          (s.user_types || []).map(esc).join(", ") + "</td></tr>",
      )
      .join("");
    output.innerHTML =
      "<table><caption>" + surfaces.length + " registered surfaces</caption>" +
      "<thead><tr><th>pattern_id</th><th>category</th><th>description</th><th>user_types</th></tr></thead>" +
      "<tbody>" + rows + "</tbody></table>";
  } catch {
    output.innerHTML = '<p class="muted">Failed to load catalog.</p>';
  }
})();

function esc(s) {
  var d = document.createElement("span");
  d.textContent = String(s != null ? s : "");
  return d.innerHTML;
}
