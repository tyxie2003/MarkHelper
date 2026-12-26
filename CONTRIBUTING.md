# Contributing

Focused fixes, documentation, and bug reports are welcome. Discuss major grading,
permission, or data-handling changes in an issue first.

## Setup and tests

Follow [the README](README.md). Python 3.9+ uses only the standard library; the
extension is plain JavaScript. No pip, npm, or build step is needed. Node.js is
required only for tests. The extension is Safari-oriented; other browsers need
separate testing.

From the repository root:

```sh
node --test tests/*.test.cjs
python3 -m unittest discover -s bridge -p 'test*.py'
```

Tests use mocks and make no OpenAI requests. Keep credentials and live provider
calls out of them. Add regression coverage for behavior fixes; distinguish
offline results from live checks.

## Rubrics

Edit `rubric.json`, then run:

```sh
python3 generate_rubric.py
```

Commit both `rubric.json` and generated `rubric.js`; do not hand-edit the latter.
Restart the bridge, reload the extension and Crowdmark, and reconnect with the
new connection code.

## Issues and pull requests

Include versions, reproduction steps, expected/actual behavior, and checks run.
For bridge issues, add Python version and analysis mode. Use synthetic examples.
Review reports and screenshots: remove student work, identifiers, grades, signed
URLs, API keys, and connection codes.

Keep changes focused and update affected documentation. Contributions use the
[MIT License](LICENSE); share only authorized material and retain required
third-party notices.
