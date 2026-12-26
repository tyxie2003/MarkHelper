"use strict";

const IMAGE_LIMIT = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15000;

function validateImageUrl(value) {
  if (typeof value !== "string" || value.length > 32768) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || !host.includes(".") || host === "localhost" ||
      host.endsWith(".localhost") || host.endsWith(".local") || host.startsWith("[")) return null;
  // URL parsing also normalizes hexadecimal, shortened, and integer IPv4 forms.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 168)) ||
        (a === 198 && (b === 18 || b === 19))) return null;
  }
  return { url: url.href, origin: url.origin };
}

async function readSelection(tabId) {
  try {
    const selected = await browser.tabs.sendMessage(tabId, { type: "CM_GET_IMAGE_SELECTION" });
    if (!selected || selected.available !== true || typeof selected.token !== "string" ||
        !selected.token || selected.token.length > 256) return null;
    const parsed = validateImageUrl(selected.url);
    if (!parsed || selected.source_origin !== parsed.origin) return null;
    return { ...parsed, token: selected.token };
  } catch { return null; }
}

async function fetchSelectedImage(url) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, FETCH_TIMEOUT_MS);
  let reader;
  try {
    const response = await fetch(url, {
      method: "GET", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
      cache: "no-store", signal: controller.signal
    });
    if (!response.ok) return { status: "http_error", http_status: response.status };
    if (response.redirected) return { status: "network_error" };
    const mime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (mime.length > 100 || !/^image\/[a-z0-9.+-]+$/.test(mime)) return { status: "unsupported_mime" };
    const advertisedLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(advertisedLength) && advertisedLength > IMAGE_LIMIT) return { status: "too_large" };
    if (!response.body || typeof response.body.getReader !== "function") return { status: "unavailable" };
    reader = response.body.getReader();
    let byteCount = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      byteCount += chunk.value.byteLength;
      if (byteCount > IMAGE_LIMIT) {
        await reader.cancel();
        return { status: "too_large" };
      }
      // Do not retain chunks, decode the image, store it, or send its bytes elsewhere.
    }
    if (!byteCount) return { status: "unavailable" };
    return { status: "readable", byte_count: byteCount, mime_type: mime };
  } catch (error) {
    const name = ["AbortError", "TypeError", "NetworkError", "SecurityError"].includes(error?.name) ? error.name : "Error";
    return { status: timedOut ? "timeout" : "network_error", error_name: name };
  } finally {
    clearTimeout(timer);
    if (reader) { try { reader.releaseLock(); } catch {} }
    controller.abort();
  }
}

async function testSelectedImage(message) {
  if (!Number.isInteger(message.tabId) || message.tabId < 0 || typeof message.token !== "string")
    return { status: "unavailable" };
  const selected = await readSelection(message.tabId);
  if (!selected) return { status: "unavailable" };
  if (selected.token !== message.token) return { status: "stale_selection" };
  let outcome;
  try {
    const permitted = await browser.permissions.contains({ origins: [selected.origin + "/*"] });
    const beforeFetch = await readSelection(message.tabId);
    if (!beforeFetch || beforeFetch.token !== selected.token || beforeFetch.url !== selected.url)
      return { status: "stale_selection" };
    outcome = permitted ? await fetchSelectedImage(selected.url) : { status: "permission_required" };
  } catch { outcome = { status: "unavailable" }; }
  const current = await readSelection(message.tabId);
  if (!current || current.token !== selected.token || current.url !== selected.url)
    return { status: "stale_selection" };
  try {
    const receipt = await browser.tabs.sendMessage(message.tabId, {
      type: "CM_IMAGE_ACCESS_RESULT", token: selected.token, ...outcome
    });
    if (!receipt || receipt.accepted !== true) return { status: "stale_selection" };
  } catch { return { status: "stale_selection" }; }
  return outcome;
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== "CM_TEST_SELECTED_IMAGE") return undefined;
  if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL("popup.html"))
    return Promise.resolve({ status: "unavailable" });
  return testSelectedImage(message);
});
