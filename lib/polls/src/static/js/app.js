// Dashboard client-side JS

// --- Browser → Axiom log bridge ---
var _logQueue = [];
var _logTimer = null;
function sendLog(level, message, data) {
  _logQueue.push({
    level: level,
    message: message,
    data: data || {},
    url: location.href,
    timestamp: new Date().toISOString(),
  });
  if (!_logTimer) {
    _logTimer = setTimeout(flushLogs, 2000);
  }
}
function flushLogs() {
  _logTimer = null;
  if (!_logQueue.length) return;
  var batch = _logQueue.splice(0, 20);
  fetch("/api/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ events: batch }),
  }).catch(function () {}); // fire-and-forget
}
// Capture unhandled errors
window.addEventListener("error", function (e) {
  sendLog("error", "window.onerror: " + (e.message || "unknown"), {
    filename: e.filename, lineno: e.lineno, colno: e.colno,
  });
});
window.addEventListener("unhandledrejection", function (e) {
  sendLog("error", "unhandledrejection: " + (e.reason && e.reason.message || String(e.reason)), {});
});
// Flush on page unload
window.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "hidden") flushLogs();
});

(async function () {
  // Check auth — redirect to landing if not logged in
  var meRes = await fetch("/api/auth/me");
  if (meRes.status === 401) {
    window.location.href = "/";
    return;
  }
  var me = await meRes.json();
  var emailEl = document.getElementById("user-email");
  if (emailEl) emailEl.textContent = me.email || "";

  // Load balance — federated to the account service.
  async function loadBalance() {
    try {
      var res = await fetch("https://account.eloquentanalytics.com/api/balance", {
        credentials: "include",
      });
      if (res.ok) {
        var data = await res.json();
        document.getElementById("balance").textContent = data.balance;
      }
    } catch {
      document.getElementById("balance").textContent = "$0.00";
    }
  }
  await loadBalance();

  // Load history
  async function loadHistory() {
    var list = document.getElementById("history-list");
    try {
      var res = await fetch("/api/results?limit=20");
      if (!res.ok) throw new Error();
      var results = await res.json();
      if (!results.length) {
        list.innerHTML = `
          <div class="flex flex-col items-center justify-center p-12 text-center text-slate-500">
            <svg class="w-32 h-32 mb-6 text-slate-200" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1">
              <path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            <p class="text-lg">No polls yet.</p>
            <p class="text-sm">Ask your first question to get started!</p>
          </div>
        `;
        return;
      }
      list.innerHTML = results.map(function (r) {
        var date = new Date(r.createdAt).toLocaleDateString();
        var badge = "";
        if (r.winningOption) {
          badge = '<span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-emerald-100 text-emerald-800">' + escapeHtml(r.winningOption) + '</span>';
        } else if (r.isTie) {
          badge = '<span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800">Tie</span>';
        } else {
          badge = '<span class="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-800">No votes</span>';
        }
        var label = r.question || r.resultId;
        if (label.length > 80) label = label.substring(0, 77) + "...";
        return '<a href="/result/' + r.resultId + '" class="flex items-center justify-between p-4 mb-3 border border-slate-200 rounded-3xl hover:bg-slate-50 transition-colors bg-white shadow-sm">'
          + '<span class="flex-1 mr-4 overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium text-slate-800">' + escapeHtml(label) + '</span>'
          + '<span class="flex items-center space-x-2 whitespace-nowrap text-xs text-slate-500">'
          + badge
          + '<span>&middot;</span> <span>' + date + '</span>'
          + '</span>'
          + '</a>';
      }).join("");
    } catch {
      list.innerHTML = '<p class="text-slate-500 p-4">Failed to load history.</p>';
    }
  }
  await loadHistory();

  // Options management
  var optionsList = document.getElementById("options-list");
  var addOptionBtn = document.getElementById("add-option-btn");

  function getOptionInputs() {
    return optionsList.querySelectorAll(".option-input");
  }

  function updateRemoveButtons() {
    var rows = optionsList.querySelectorAll(".option-row");
    var canRemove = rows.length > 2;
    rows.forEach(function (row) {
      row.querySelector(".btn-remove-option").disabled = !canRemove;
    });
    addOptionBtn.disabled = rows.length >= 10;
  }

  addOptionBtn.addEventListener("click", function () {
    var count = getOptionInputs().length;
    if (count >= 10) return;
    var row = document.createElement("div");
    row.className = "option-row";
    row.innerHTML = '<input type="text" class="option-input" placeholder="Option ' + (count + 1) + '" maxlength="200">'
      + '<button type="button" class="btn btn-sm btn-remove-option">&times;</button>';
    optionsList.appendChild(row);
    row.querySelector(".option-input").addEventListener("input", validateForm);
    row.querySelector(".btn-remove-option").addEventListener("click", function () {
      row.remove();
      updateRemoveButtons();
      validateForm();
    });
    updateRemoveButtons();
    validateForm();
  });

  // Wire up initial remove buttons
  optionsList.querySelectorAll(".btn-remove-option").forEach(function (btn) {
    btn.addEventListener("click", function () {
      btn.closest(".option-row").remove();
      updateRemoveButtons();
      validateForm();
    });
  });

  // Wire up initial option inputs for validation
  optionsList.querySelectorAll(".option-input").forEach(function (inp) {
    inp.addEventListener("input", validateForm);
  });

  // Character counter and validation
  var prompt = document.getElementById("prompt");
  var charCount = document.getElementById("char-count");
  var submitBtn = document.getElementById("submit-btn");
  var generateBtn = document.getElementById("generate-options-btn");
  var generateBtnText = document.getElementById("generate-options-text");

  function validateForm() {
    var len = prompt.value.trim().length;
    charCount.textContent = len;
    var promptOk = len >= 10;

    var opts = [];
    getOptionInputs().forEach(function (inp) {
      var v = inp.value.trim();
      if (v.length > 0) opts.push(v);
    });
    var optionsOk = opts.length >= 2;

    submitBtn.disabled = !(promptOk && optionsOk);

    // Enable generate button when question is long enough (and not currently generating)
    if (generateBtn && !generateBtn.dataset.generating) {
      generateBtn.disabled = !promptOk;
    }
  }

  prompt.addEventListener("input", validateForm);

  // Generate with AI
  if (generateBtn) {
    generateBtn.addEventListener("click", async function () {
      var question = prompt.value.trim();
      if (question.length < 10) return;

      generateBtn.disabled = true;
      generateBtn.dataset.generating = "true";
      generateBtnText.textContent = "Generating...";

      try {
        var res = await fetch("/api/generate-options", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: question }),
        });

        console.log("[generate-options] status:", res.status);
        var text = await res.text();
        console.log("[generate-options] body:", text.slice(0, 500));
        var data;
        try { data = JSON.parse(text); } catch (parseErr) {
          console.error("[generate-options] JSON parse failed:", parseErr, "body:", text.slice(0, 200));
          sendLog("error", "generate-options JSON parse failed", { status: res.status, body: text.slice(0, 500) });
          alert("Server returned invalid response (status " + res.status + "). Please try again.");
          return;
        }

        if (!res.ok) {
          sendLog("warn", "generate-options server error", { status: res.status, error: data.error });
          alert(data.error || "Failed to generate options (status " + res.status + ")");
          return;
        }

        // Clear existing option rows
        optionsList.innerHTML = "";

        // Create new rows for each generated option
        data.options.forEach(function (optText, i) {
          var row = document.createElement("div");
          row.className = "option-row flex items-center space-x-3";
          row.innerHTML = '<input type="text" class="option-input flex-1 bg-white border border-slate-200 text-slate-900 rounded-xl px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-primary transition-shadow" placeholder="Option ' + (i + 1) + '" maxlength="200">'
            + '<button type="button" class="btn-remove-option flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed">'
            + '<svg class="h-5 w-5" viewBox="0 0 20 20" fill="currentColor"><path fill-rule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clip-rule="evenodd" /></svg>'
            + '</button>';
          optionsList.appendChild(row);
          row.querySelector(".option-input").value = optText;
          row.querySelector(".option-input").addEventListener("input", validateForm);
          row.querySelector(".btn-remove-option").addEventListener("click", function () {
            row.remove();
            updateRemoveButtons();
            validateForm();
          });
        });

        updateRemoveButtons();
        validateForm();
      } catch (err) {
        console.error("[generate-options] caught:", err);
        sendLog("error", "generate-options fetch failed", { error: err && err.message || String(err), name: err && err.name });
        var detail = err && err.message ? " (" + err.message + ")" : "";
        alert("Network error generating options" + detail + ". Please try again.");
      } finally {
        delete generateBtn.dataset.generating;
        generateBtnText.textContent = "Generate with AI";
        // Re-evaluate disabled state based on question length
        generateBtn.disabled = prompt.value.trim().length < 10;
      }
    });
  }

  // Submit poll
  var form = document.getElementById("poll-form");
  var status = document.getElementById("form-status");
  var resultDiv = document.getElementById("poll-result");

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    var text = prompt.value.trim();
    if (text.length < 10) return;

    var opts = [];
    getOptionInputs().forEach(function (inp) {
      var v = inp.value.trim();
      if (v.length > 0) opts.push(v);
    });
    if (opts.length < 2) return;

    submitBtn.disabled = true;
    status.textContent = "Starting poll...";
    resultDiv.style.display = "none";

    try {
      var res = await fetch("/api/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: text,
          options: opts,
          poll_type: document.getElementById("poll-type").value,
          preset: document.getElementById("preset").value,
          confidence_threshold: parseFloat(document.getElementById("confidence-threshold").value) || 0.95,
          max_cost_usd: parseFloat(document.getElementById("max-cost").value) || 1.0,
          visibility: document.getElementById("visibility") ? document.getElementById("visibility").value : "private",
          surface: "dashboard",
          async: true,
        }),
      });

      console.log("[poll-submit] status:", res.status);
      var text2 = await res.text();
      console.log("[poll-submit] body:", text2.slice(0, 500));
      var data;
      try { data = JSON.parse(text2); } catch (parseErr) {
        console.error("[poll-submit] JSON parse failed:", parseErr, "body:", text2.slice(0, 200));
        sendLog("error", "poll-submit JSON parse failed", { status: res.status, body: text2.slice(0, 500) });
        status.textContent = "";
        resultDiv.style.display = "block";
        resultDiv.innerHTML = '<div class="alert alert-error">Server returned invalid response (status ' + res.status + '). Please try again.</div>';
        submitBtn.disabled = false;
        return;
      }

      if (!res.ok && res.status !== 202) {
        sendLog("warn", "poll-submit server error", { status: res.status, error: data.error });
        status.textContent = "";
        resultDiv.style.display = "block";
        resultDiv.innerHTML = '<div class="alert alert-error">' + escapeHtml(data.error || "Poll failed (status " + res.status + ")") + '</div>';
        submitBtn.disabled = false;
        return;
      }

      // Redirect to result page — it will auto-refresh until complete
      window.location.href = "/result/" + data.poll_id;
    } catch (err) {
      console.error("[poll-submit] caught:", err);
      sendLog("error", "poll-submit fetch failed", { error: err && err.message || String(err), name: err && err.name });
      status.textContent = "";
      resultDiv.style.display = "block";
      var detail = err && err.message ? " (" + escapeHtml(err.message) + ")" : "";
      resultDiv.innerHTML = '<div class="alert alert-error">Network error' + detail + '. Please try again.</div>';
      submitBtn.disabled = false;
    }
  });

  function escapeHtml(str) {
    var div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }
})();
