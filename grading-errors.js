(() => {
  "use strict";
  // One public error vocabulary for the background service and grading panel.
  // Provider messages and arbitrary diagnostic strings never enter this contract.
  const service = {
    rubric_unavailable: "The rubric could not be loaded. Run python3 generate_rubric.py to check rubric.json, then restart the local service.",
    invalid_pages: "Select 1–8 distinct pages belonging to this question's solution.",
    image_too_large: "An answer image exceeds the 8 MiB limit. No analysis was run.",
    unsupported_image: "The local service accepts JPEG, PNG and WebP answer images.",
    invalid_image: "An answer image is empty or does not match its declared format. Download the report to diagnose it.",
    images_too_large: "The selected answer images exceed the 24 MiB total limit. Select fewer pages.",
    invalid_analysis: "The AI response did not pass the rubric checks. No marks were proposed or applied. Download the report before retrying.",
    provider_response_too_large: "The AI response exceeded the size limit. No marks were applied. Download the report before retrying.",
    api_auth_failed: "OpenAI did not accept the API key. Restart the local service with a working API key; never enter that key in Crowdmark.",
    api_access_denied: "This API account cannot use the requested analysis. Check its permissions and model access.",
    model_unavailable: "The selected AI model is unavailable to this API account. Check the model configured in the local service.",
    api_rate_limit: "OpenAI reported a rate or usage limit. Check the API account and wait before trying again.",
    api_billing_error: "OpenAI reported unavailable API credits. Check the API organization's billing or credits before trying again.",
    api_request_rejected: "OpenAI rejected the analysis request. Download the report so its error code and rejected parameter can be checked before retrying.",
    api_request_failed: "The API request failed. Download the report for its HTTP status and error details before retrying.",
    api_provider_error: "OpenAI returned a server error. No marks were applied; try again later.",
    api_network_error: "The local service could not reach OpenAI. Check its network connection.",
    api_timeout: "The OpenAI request timed out. No comments were placed.",
    api_response_failed: "OpenAI reported that the analysis failed. Download the report for its error details before retrying.",
    invalid_provider_response: "OpenAI returned an unreadable or incomplete grading proposal. No marks were applied. Download the report before retrying.",
    incomplete_analysis: "The AI analysis stopped before completing. No marks were applied. Download the report for the reported reason before retrying.",
    analysis_unavailable: "The AI did not provide a grading proposal for these images. Review the work manually or download the report.",
    invalid_headers: "The local service rejected the request headers. Reload the updated extension and restart its matching local service.",
    invalid_host: "The local service rejected the connection address. Use the service included with this extension.",
    invalid_origin: "The local service rejected the browser origin. Check that the new service is running; share these safe error details if it still fails.",
    invalid_preflight: "The browser's local connection check was rejected. Download the report to diagnose it.",
    connection_code_invalid: "The local connection code has changed. Reconnect using the code shown by the running service.",
    not_found: "The local service endpoint was not found. Restart the service included with this extension update.",
    method_not_allowed: "The local service rejected the request method. Restart the service included with this extension update.",
    invalid_content_type: "The local service rejected the request format. Download the report to diagnose it.",
    request_too_large: "The selected image request exceeds the local service's size limit. Select fewer pages.",
    invalid_json: "The local service could not read the image request. Download the report to diagnose it.",
    analysis_busy: "Another analysis is still running. Wait for it to finish before starting another.",
    analysis_failed: "The local analysis stopped unexpectedly. No marks were applied. Download the report before retrying.",
    invalid_length: "The local service could not read the request length. Download the report to diagnose it.",
    incomplete_request: "The local service did not receive the complete image request. Download the report to diagnose it.",
    invalid_health_check: "The local connection test was rejected. Restart the service included with this extension update.",
    request_timeout: "The local image request timed out. No comments were placed."
  };
  const local = {
    job_expired: "The extension's temporary analysis session ended. No marks were applied. Download the report before starting a new analysis.",
    invalid_phase: "The analysis stopped because a step arrived in the wrong order or was repeated. No marks were applied. Download the report to diagnose it.",
    invalid_request: "The analysis request could not be started. Reload Crowdmark and select its current answer pages.",
    too_large: "The selected images exceed the analysis size limit. Select fewer pages.",
    unauthorized: "The extension could not verify this request. Reload Crowdmark and use its grading panel.",
    busy: service.analysis_busy,
    cancelled: "Analysis was cancelled. No comments were placed.",
    invalid_connection_code: "Enter the connection code printed by the local service.",
    local_permission_required: "Allow the local service connection from the extension's toolbar popup, then analyze again.",
    bridge_version_mismatch: "Bridge version or rubric mismatch. Regenerate rubric.js, reload the extension, and restart the included bridge v0.6.5.",
    bridge_not_connected: "Connect the local service in the extension's toolbar popup, then try Analyze again.",
    image_permission_required: "Image access is needed. Open the extension's toolbar popup and allow the selected image hosts.",
    selection_check_failed: "The extension could not confirm the selected pages through its message channel. Download the report so the failed check can be identified. No marks were applied.",
    stale_selection: "The selected answer pages changed or are no longer available. Check the page list before analyzing again.",
    stale_pages: "The answer images changed during analysis. Select the current question and analyze again.",
    bridge_unavailable: "The local service is not available. Start it and connect from the toolbar popup.",
    bridge_invalid_response: "The local service returned an unexpected response. Download the report and check that both components are updated.",
    bridge_unauthorized: service.connection_code_invalid,
    bridge_timeout: "The local analysis timed out. No comments were placed.",
    image_fetch_failed: "An answer image could not be read. Check that it is loaded and allow its host in the extension's toolbar popup.",
    unsupported_mime: service.unsupported_image,
    image_timeout: "An answer image took too long to load. Check the image and try again.",
    storage_unavailable: "The extension could not access its saved connection. Reconnect from its toolbar popup.",
    extension_unavailable: "The Safari extension is unavailable in this tab. Reload Crowdmark after loading the complete extension."
  };
  // Recognize earlier status names without losing their diagnostic meaning.
  const messages = Object.freeze({ ...service, ...local,
    permission_required: local.image_permission_required, timeout: local.bridge_timeout,
    api_auth_error: service.api_auth_failed, model_not_available: service.model_unavailable
  });
  const diagnosticValues = {
    stage: ["api_request", "api_response", "analysis_validation", "request_validation", "selection_validation"],
    provider_code: ["invalid_api_key", "invalid_request_error", "invalid_json_schema", "unsupported_parameter", "unsupported_value", "model_not_found", "permission_denied", "insufficient_permissions", "rate_limit_exceeded", "insufficient_quota", "billing_hard_limit_reached", "billing_not_active", "organization_deactivated", "server_error", "internal_error", "overloaded", "context_length_exceeded", "invalid_image", "invalid_image_format", "invalid_base64_image", "image_parse_error", "image_too_large", "content_policy_violation", "content_filter", "other"],
    parameter: ["model", "input", "input.image_url", "input.detail", "input.type", "input.content", "text.format", "text.format.type", "text.format.name", "text.format.strict", "text.format.schema", "max_output_tokens", "reasoning", "reasoning.effort", "store", "other"],
    response_status: ["completed", "incomplete", "failed", "cancelled", "queued", "in_progress", "other"],
    incomplete_reason: ["max_output_tokens", "content_filter", "other"],
    origin_kind: ["missing", "null", "safari_web_extension", "chrome_extension", "webkit_extension", "safari_extension", "web", "other"],
    request_method: ["GET", "POST", "OPTIONS", "other"],
    selection_checkpoint: ["initial", "before_image", "before_upload", "after_analysis"],
    selection_reason: ["no_reply", "unavailable", "no_active_request", "nonce_mismatch", "stale_page", "invalid_reply", "invalid_pages", "invalid_page_id", "invalid_source", "duplicate_page", "duplicate_source", "origin_mismatch", "snapshot_changed", "cancelled"]
  };
  const knownCode = code => typeof code === "string" && Object.hasOwn(messages, code);
  const isBridgeCode = code => typeof code === "string" && Object.hasOwn(service, code);
  function safeDiagnostics(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const result = {};
    for (const [key, values] of Object.entries(diagnosticValues)) {
      if (values.includes(value[key])) result[key] = value[key];
    }
    if (Number.isInteger(value.http_status) && value.http_status >= 100 && value.http_status <= 599) result.http_status = value.http_status;
    for (const key of ["local_service_checked", "analysis_command_sent", "analysis_request_sent", "analysis_response_received"]) {
      if (typeof value[key] === "boolean") result[key] = value[key];
    }
    if (Number.isInteger(value.images_fetched) && value.images_fetched >= 0 && value.images_fetched <= 8) result.images_fetched = value.images_fetched;
    return Object.keys(result).length ? result : null;
  }
  function failure(code, diagnostics, fallback = "bridge_unavailable") {
    const accepted = knownCode(code), result = { status: "error", code: accepted ? code : fallback };
    const safe = accepted ? safeDiagnostics(diagnostics) : null;
    if (safe) result.diagnostics = safe;
    return result;
  }
  function describe(code, diagnostics) {
    const safeCode = knownCode(code) ? code : "analysis_failed", safe = safeDiagnostics(diagnostics);
    let message = messages[safeCode];
    if (safeCode === "incomplete_analysis" && safe?.incomplete_reason === "max_output_tokens") {
      message = "The AI reached its response token limit before completing the grading proposal. No marks were applied. Download the report so the analysis settings can be adjusted.";
    }
    if (safeCode === "selection_check_failed" && safe?.analysis_command_sent && !Object.hasOwn(safe, "analysis_request_sent")) {
      message = "The analysis command was sent but its reply did not return to this page. Whether it reached OpenAI is unknown. No marks were applied; download the report before starting another analysis.";
    }
    const details = [safeCode];
    if (safe?.http_status) details.push("HTTP " + safe.http_status);
    for (const key of ["provider_code", "parameter", "response_status", "incomplete_reason", "origin_kind", "request_method", "selection_checkpoint", "selection_reason"]) {
      if (safe?.[key]) details.push(key.replaceAll("_", " ") + ": " + safe[key]);
    }
    return message + "\nDetails: " + details.join(" · ");
  }
  globalThis.__CMGradingErrors = Object.freeze({
    bridgeCodes: Object.freeze(Object.keys(service)), knownCode, isBridgeCode, safeDiagnostics, failure, describe
  });
})();
