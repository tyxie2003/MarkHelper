"use strict";

const statusNode = document.getElementById("status");
const hostNode = document.getElementById("host");
const testButton = document.getElementById("test");
const refreshButton = document.getElementById("refresh");
let selection = null;
let busy = false;
let refreshing = false;

const messages = {
  permission_denied: "Permission was not granted. No image was requested.",
  permission_required: "Image-host permission is still missing. Try the permission button again.",
  stale_selection: "The answer or selection changed. Select the current answer, then refresh this popup.",
  unavailable: "The selected image is unavailable. Select an answer in the page panel, then refresh.",
  http_error: "The image server did not return a successful response. The report records the HTTP status only.",
  too_large: "The image exceeds the 20 MiB test limit. Reading was stopped.",
  unsupported_mime: "The server did not identify the response as an image. No content was retained.",
  timeout: "The image request exceeded 15 seconds and was stopped.",
  network_error: "The image request could not complete. A redirect or network restriction may be involved."
};

function show(text) { statusNode.textContent = text; }

async function refreshSelection() {
  if (busy || refreshing) return;
  refreshing = true; refreshButton.disabled = true;
  selection = null; testButton.disabled = true; hostNode.textContent = "No answer selected";
  show("Checking the selected answer…");
  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    const page = tab?.url ? new URL(tab.url) : null;
    if (!page || page.protocol !== "https:" || page.hostname !== "app.crowdmark.com") {
      show("Open the Crowdmark grading tab, then open this popup again."); return;
    }
    const result = await browser.tabs.sendMessage(tab.id, { type: "CM_GET_IMAGE_SELECTION" });
    if (!result || result.available !== true || typeof result.token !== "string") {
      show("In the page panel, choose an answer image and click Use selected surface. Then click Refresh selection here."); return;
    }
    const image = new URL(result.url);
    if (image.protocol !== "https:" || image.username || image.password || result.source_origin !== image.origin)
      throw new Error("unavailable");
    selection = { tabId: tab.id, token: result.token, origin: image.origin };
    hostNode.textContent = image.host;
    testButton.disabled = false;
    show("Allow this image host to test a complete image read. The request uses no cookies and follows no redirects.");
  } catch {
    show("The probe is not available in this tab. Allow Crowdmark access, reload the grading page, and select an answer in the page panel.");
  } finally {
    refreshing = false; refreshButton.disabled = busy;
  }
}

async function recordPermissionDenial(chosen) {
  try {
    await browser.tabs.sendMessage(chosen.tabId, {
      type: "CM_IMAGE_ACCESS_RESULT", token: chosen.token, status: "permission_denied"
    });
  } catch { /* A closed or changed page needs no result. */ }
}

testButton.addEventListener("click", async () => {
  if (!selection || busy || refreshing) return;
  const chosen = { ...selection };
  // Keep the request directly inside the user gesture, with no preceding await.
  let permissionRequest;
  try { permissionRequest = browser.permissions.request({ origins: [chosen.origin + "/*"] }); }
  catch { show(messages.permission_denied); await recordPermissionDenial(chosen); return; }
  busy = true; testButton.disabled = true; refreshButton.disabled = true;
  show("Waiting for permission, then testing image access…");
  try {
    const granted = await permissionRequest;
    if (!granted) { show(messages.permission_denied); await recordPermissionDenial(chosen); return; }
    const result = await browser.runtime.sendMessage({
      type: "CM_TEST_SELECTED_IMAGE", tabId: chosen.tabId, token: chosen.token
    });
    if (result?.status === "readable" && Number.isSafeInteger(result.byte_count))
      show(`Image bytes are readable (${result.byte_count.toLocaleString()} bytes). Nothing was uploaded or retained. Download the updated report from the page panel.`);
    else show(messages[result?.status] || messages.unavailable);
  } catch { show(messages.unavailable); }
  finally { busy = false; testButton.disabled = !selection; refreshButton.disabled = false; }
});

refreshButton.addEventListener("click", refreshSelection);
refreshSelection();
