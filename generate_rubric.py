#!/usr/bin/env python3
"""Validate rubric.json and regenerate the browser's rubric.js (no dependencies)."""
import json
from pathlib import Path
from bridge.server import load_rubric, rubric_fingerprint, BridgeError

ROOT = Path(__file__).resolve().parent

def main():
    try:
        rubric = load_rubric(ROOT / 'rubric.json')
    except BridgeError as exc:
        raise SystemExit('Invalid rubric.json: ' + exc.message)
    text = ('/* Generated from rubric.json by generate_rubric.py. Do not edit. */\n'
            '(() => {\n  const rubric = ' + json.dumps(rubric, ensure_ascii=True, indent=2) + ';\n'
            '  const freeze = value => { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };\n'
            '  globalThis.__CMGradingRubric = freeze(rubric);\n'
            '  globalThis.__CMGradingRubricFingerprint = ' + json.dumps(rubric_fingerprint(rubric)) + ';\n})();\n')
    (ROOT / 'rubric.js').write_text(text, encoding='utf-8')
    print(f"Generated rubric.js: {rubric['title']} ({rubric['total_points']} points)")

if __name__ == '__main__':
    main()
