# Local AI bridge

[Project setup](../README.md) · [User guide](../docs/USAGE.md) · [Privacy](../PRIVACY.md)

Bridge **v0.6.5** accompanies extension **v0.8.6**. It requires Python 3.9+, uses
only the standard library, and listens at `127.0.0.1:8765`.

## Start

Keep the package together, including the root `rubric.json`. From that root:

```sh
python3 bridge/server.py
```

On macOS, opening `bridge/Start.command` also works.

1. Enter your OpenAI API key at the hidden prompt, or supply `OPENAI_API_KEY`.
2. Paste the printed **connection code** into the extension popup's **Local
   connection code** field and click **Connect**. This code is separate from
   your API key; the key stays in the bridge process.
3. Keep Terminal open. **Ctrl-C** stops the bridge; restarting creates a new
   connection code.

Usage follows your OpenAI API account's billing, independently of ChatGPT sign-in.
Connect checks the local bridge and rubric; it does **not** validate API keys or
model access.

## Models

| Mode | Configured model | Reasoning |
| --- | --- | --- |
| Fast (default) | `gpt-6.2-sol` | Low |
| Standard | `gpt-6.2-astra` | Low |
| Thorough | `gpt-6.2-astra` | High |

Override Fast with `OPENAI_FAST_MODEL`; override Standard/Thorough with
`OPENAI_MODEL`. These identifiers do not guarantee account access. Models must
support images, strict JSON-schema output, and the selected reasoning effort.

Analyze sends selected images and the rubric to OpenAI: one streaming request,
180-second socket timeout, **no automatic retry**. A failed attempt may already
have reached OpenAI. See [Privacy](../PRIVACY.md) for data handling.

## Troubleshooting

- **Port occupied / connection failed:** stop older bridges; check Terminal,
  the current code, and Safari's local-service permission.
- **Rubric mismatch:** run `python3 generate_rubric.py` from the root, restart
  the bridge, reload the extension and Crowdmark, and reconnect.
- **API errors:** check the account's key, model access, and quota. Download the
  error report and review it before sharing.

[Contributing](../CONTRIBUTING.md) covers offline tests and safe bug reports.
