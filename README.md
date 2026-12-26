# Crowdmark Formula Review

An experimental Safari extension for reviewing handwritten answers on Crowdmark. It locates evidence, suggests rubric-based points, and places native annotations only after your approval.

**Extension:** 0.8.6 · **Bridge:** 0.6.5 · **License:** [MIT](LICENSE)

## Setup

You need macOS Safari with temporary-extension support, Python 3.9+, and an OpenAI API account for AI analysis. No npm or pip installation is needed. API usage is billed to your account; ChatGPT browser sign-in is not used.

1. Clone or extract the repository. In Safari, enable **Settings > Advanced > Show features for web developers**, then choose **Developer > Add Temporary Extension**. Select the folder containing `manifest.json` and allow Crowdmark access.
2. From that folder, start the bridge:

   ```sh
   python3 bridge/server.py
   ```

3. Enter your API key at the hidden Terminal prompt. Keep Terminal open. Paste the separate **connection code** into the extension popup and select **Connect**. Grant local-service and selected image-host permissions when requested.
4. Reload Crowdmark and check that the selected pages belong to the question you are grading.

Safari removes temporary extensions after 24 hours or when it quits; see [Apple's setup guide](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension). Chrome, Firefox, Edge, and iOS support is not established. For model configuration or connection errors, see [bridge setup](bridge/README.md).

## Review an answer

Select the answer pages, choose an analysis mode, and click **Analyze**. Review each judgment and its highlighted evidence. Early results are provisional; approval becomes available after validation.

Adjust points or feedback before approving. Full credit attempts a checkmark; reduced credit attempts a negative-point comment. **Those comments can change Crowdmark's calculated score.** Verify the native annotations and final total; the helper does not directly set the final question score.

| Shortcut | Action |
| --- | --- |
| Q | Analyze when enabled |
| N / P | Next / previous judgment |
| Space | Activate the enabled approval or confirmation button |

Shortcuts ignore typing fields and held-key repeats. See the [user guide](docs/USAGE.md) for manual placement and scoring details.

## Customize the rubric

The included rubric is a 16-point rotating-spring example. Adapt it to your question before use: edit `rubric.json`, then run:

```sh
python3 generate_rubric.py
```

Restart the bridge, reload the extension and Crowdmark, and reconnect with the new code. Keep the generated `rubric.js` alongside the JSON. See [rubric rules](docs/USAGE.md#rubric-rules).

## Data and limits

- Analysis sends **complete selected images and the rubric to OpenAI** through the local bridge. Highlights do not crop or redact uploads. Use material you are authorized to send; read [PRIVACY.md](PRIVACY.md).
- Limits: eight JPEG/PNG/WebP pages, 8 MiB each, 24 MiB total.
- AI judgments and native placement need human verification. Live Safari/Crowdmark behavior and grading accuracy remain unverified.
- Requests are not retried automatically. A lost response may still represent a billable request.

## Development and support

See [CONTRIBUTING.md](CONTRIBUTING.md), [validation results](VALIDATION.txt), and the [changelog](CHANGELOG.md). Report bugs through GitHub Issues with reproduction steps and browser details; remove student data and credentials.

## Purpose

This project aims to reduce repetitive work and improve workers' control over their time. This aspiration adds no conditions to the MIT License. This is an independent project; no Crowdmark or OpenAI endorsement is implied.
