// Human landing: tiny progressive enhancement that confirms the namespaced
// asset (/_human/app.js) loaded and the catalog is reachable.
fetch("/api/surfaces")
  .then((r) => r.json())
  .then((surfaces) => {
    const status = document.getElementById("status");
    if (status && Array.isArray(surfaces)) {
      status.dataset.surfaceCount = String(surfaces.length);
    }
  })
  .catch(() => {
    /* offline / non-fatal */
  });
