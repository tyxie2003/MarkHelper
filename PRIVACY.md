# Privacy and data handling

Applies to extension v0.8.6 and bridge v0.6.5. Updated 26 December 2026.

## Data flow

**Analyze** or **Q** fetches the complete selected answer images and sends them through the loopback bridge to OpenAI’s Responses API, together with the complete active rubric and grading instructions, using your API account. Preview boxes do not crop uploads; visible names and identifiers are **not redacted**. Only submit work you are authorized to share.

Selecting pages, previewing, connecting, and image diagnostics do not start AI analysis. This version has no analytics, advertising, or maintainer-operated upload service.

## Permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Connection code and limited image-host metadata. |
| `https://app.crowdmark.com/*` | Read displayed answers and operate annotation controls. |
| Optional `https://*/*` | Request access to selected image-host origins. |
| Optional `http://127.0.0.1/*` | Reach the bridge at `127.0.0.1:8765`. |

## Local storage

- **Credentials:** The bridge holds your OpenAI API key in memory. A separate connection code persists in browser storage; **Forget connection** removes it and cancels extension jobs, but does not revoke website permissions.
- **Host metadata:** Browser storage holds up to 20 tab records containing origins, page counts, and expiry timestamps, without image paths or answer content. Records become invalid after two minutes; this is not timed deletion. Expired records may remain until later metadata writes or storage cleanup.
- **Review data:** Images, results, and feedback stay in memory. Closing/reloading the page clears its review state. The bridge writes no images, keys, results, request logs, or usage statistics to disk. These application behaviors do not guarantee secure erasure.
- **Reports:** Downloaded compatibility reports contain diagnostics, excluding answer content, credentials, and full URLs. Files remain until you delete them.

## External services

`store: false` does not guarantee zero OpenAI retention; see [API data controls](https://developers.openai.com/api/docs/guides/your-data). Cancelling or clearing local data cannot recall an already-sent request.

Explicit approval can write checkmarks or feedback with deductions to Crowdmark and may affect calculated scores. Clearing extension data does not remove saved annotations; manage them in Crowdmark.
