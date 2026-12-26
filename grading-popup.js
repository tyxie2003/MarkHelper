(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const code = $("cm-bridge-code"), connect = $("cm-bridge-connect"), forget = $("cm-bridge-forget");
  const status = $("cm-bridge-status"), hosts = $("cm-grading-hosts");
  const allow = $("cm-grading-allow"), refresh = $("cm-grading-refresh");
  let selectedOrigins = [], busy = false, refreshing = false, userInteracted = false;
  const explain = {
    bridge_unavailable: "Start the local service and leave its Terminal window open, then try Connect again.",
    bridge_unauthorized: "The connection code does not match this local service. Copy the current code from Terminal.",
    invalid_connection_code: "Paste the local connection code printed by Start.command.",
    local_permission_required: "Allow access to the local service when Safari asks.",
    bridge_version_mismatch: "Start the local service included with this package (bridge v0.6.5).",
    bridge_timeout: "The local service did not respond in time. Check its Terminal window.",
    storage_unavailable: "Safari could not update the saved connection. Check the extension's access."
  };
  function lock() { connect.disabled = forget.disabled = busy; allow.disabled = busy || refreshing || !selectedOrigins.length; refresh.disabled = busy || refreshing; }
  function publicOrigin(value) {
    if (typeof value !== "string" || value.length > 2048) return null;
    let parsed;
    try { parsed = new URL(value); } catch { return null; }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.origin !== value) return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (!host || !host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.startsWith("[")) return null;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a, b] = host.split(".").map(Number);
      if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
          (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && (b === 0 || b === 168)) || (a === 198 && (b === 18 || b === 19))) return null;
    }
    return parsed.origin;
  }
  function crowdmarkTab(tab) {
    if (!Number.isInteger(tab?.id) || tab.id < 0) return false;
    try {
      const url = new URL(tab.url);
      return url.origin === "https://app.crowdmark.com" && !url.username && !url.password;
    } catch { return false; }
  }
  async function refreshPages() {
    if (busy || refreshing) return;
    refreshing = true; selectedOrigins = []; lock();
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true }), tab = tabs[0];
      if (!crowdmarkTab(tab)) throw new Error();
      const result = await browser.runtime.sendMessage({ type: "CM_GRADING_GET_HOSTS", tabId: tab.id });
      if (result?.status !== "ok" || result.available !== true || !Number.isInteger(result.page_count) ||
          result.page_count < 1 || result.page_count > 8 || !Array.isArray(result.origins) ||
          !result.origins.length || result.origins.length > result.page_count) throw new Error();
      const origins = result.origins.map(publicOrigin);
      if (origins.some(origin => !origin) || new Set(origins).size !== origins.length) throw new Error();
      // A delayed cache reply must not enable permissions for a tab the user left.
      const current = (await browser.tabs.query({ active: true, currentWindow: true }))[0];
      if (!crowdmarkTab(current) || current.id !== tab.id || current.url !== tab.url) throw new Error();
      selectedOrigins = origins;
      hosts.textContent = `${result.page_count} checked page(s): ${selectedOrigins.map(origin => new URL(origin).host).join(", ")}`;
    } catch { hosts.textContent = "Choose this question's pages in the Crowdmark panel, then refresh here."; }
    finally { refreshing = false; lock(); }
  }
  connect.addEventListener("click", async () => {
    if (busy) return;
    userInteracted = true;
    const token = code.value.trim();
    if (/^sk-/.test(token)) { status.textContent = "Enter the API key in Terminal. This field takes only the local connection code."; code.value = ""; return; }
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) { status.textContent = explain.invalid_connection_code; return; }
    let permission;
    try { permission = browser.permissions.request({ origins: ["http://127.0.0.1/*"] }); }
    catch { status.textContent = explain.local_permission_required; return; }
    busy = true; lock(); status.textContent = "Connecting to your local service…";
    try {
      if (!await permission) { status.textContent = explain.local_permission_required; return; }
      const result = await browser.runtime.sendMessage({ type: "CM_BRIDGE_CONNECT", token });
      status.textContent = result?.status === "ok" ? `Connected. Local request test passed. Standard/Thorough model: ${result.model}. The rubric totals ${result.rubric_total} points.` : (explain[result?.code] || (globalThis.__CMGradingErrors.knownCode(result?.code) ? globalThis.__CMGradingErrors.describe(result.code, result.diagnostics) : explain.bridge_unavailable));
      if (result?.status === "ok") code.value = "";
    } catch { status.textContent = explain.bridge_unavailable; }
    finally { busy = false; lock(); }
  });
  forget.addEventListener("click", async () => {
    if (busy) return;
    userInteracted = true;
    busy = true; lock();
    try {
      const result = await browser.runtime.sendMessage({ type: "CM_BRIDGE_FORGET" });
      if (result?.status !== "ok") { status.textContent = explain.storage_unavailable; return; }
      code.value = ""; status.textContent = "Local connection forgotten.";
    }
    catch { status.textContent = explain.storage_unavailable; }
    finally { busy = false; lock(); }
  });
  allow.addEventListener("click", async event => {
    if (event?.isTrusted !== true || busy || refreshing || !selectedOrigins.length) return;
    userInteracted = true;
    let request;
    try { request = browser.permissions.request({ origins: selectedOrigins.map(origin => origin + "/*") }); }
    catch { status.textContent = "Safari could not request image access. Refresh the selected pages and try again."; return; }
    busy = true; lock();
    try { status.textContent = await request ? "Image-host access allowed. Return to the page panel and click Analyze when ready." : "Image access was not granted. No analysis was started."; }
    catch { status.textContent = "Image access could not be granted."; }
    finally { busy = false; lock(); }
  });
  refresh.addEventListener("click", refreshPages);
  browser.runtime.sendMessage({ type: "CM_BRIDGE_STATUS" }).then(result => {
    if (!busy && !userInteracted) status.textContent = result?.configured ? "A local connection code is saved. Start that service before analyzing." : "Start the local service and enter its connection code.";
  }).catch(() => { if (!busy && !userInteracted) status.textContent = explain.storage_unavailable; });
  refreshPages();
})();
