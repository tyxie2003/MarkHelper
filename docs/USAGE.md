# User guide

[Setup](../README.md) · [Bridge](../bridge/README.md) · [Privacy](../PRIVACY.md)

## Pages and review

Automatic selection uses Crowdmark's visible page grouping. Check it before analysis. Manual checkboxes take priority; **Auto-select question pages** restores automatic selection. Scroll to load missing images, then use **Refresh page list**. **View page** does not change selection.

Analyze shows completed judgments progressively. Provisional results can be inspected and navigated, but approval and score editing wait for full validation. Navigation and **Preview location** highlight evidence without writing annotations. Inspect missing or unreliable locations manually.

Resize or minimize the panel as needed. Changing questions discards stale analysis and never starts another request automatically.

## Approval and scores

**Approve & Next** uses your current points and feedback:

- Full credit: attempts a native checkmark.
- Reduced credit: attempts a native comment with deduction **approved points minus criterion maximum**.

Supply feedback if you lower an originally full-credit result. If tool detection fails, select Crowdmark's native tool and use **Place with selected tool**. If placement is uncertain, inspect and finish it manually before using the panel's confirmation button. Check for an existing annotation before repeating an action.

The duplicate-placement guard lasts only for the session. Correct approved deductions in Crowdmark itself. Avoid mixing positive-point comments with this negative-deduction workflow. A manually assigned question score overrides automatic comment points; check the final score, including all-correct answers that may still need a manual total.

## Rubric rules

Edit `rubric.json` and regenerate `rubric.js` as described in the README. Each criterion needs `id`, `label`, `max_points`, `expected`, and `correct_comment`. IDs must be unique; `base` is reserved. Use integer points, with total points equal to base credit plus criterion maxima.

A nonempty `review_note` forces human scoring for that criterion. The shipped rubric has seven criteria, no mandatory review notes, and allocations (a) 4, (b) 3, (c) 5, (d) 4: **16 points**.

The engine gives full credit for correct or propagated work and deducts one point per independent originating mistake. Uncertain results and excessive deductions require manual review; missing evidence alone is not a deduction. Different scoring algorithms or fractional marks require code changes.

## Problems

For connection, model, or quota errors, see [bridge troubleshooting](../bridge/README.md). For a missing panel, check Safari permissions and reload Crowdmark.

Use **Download report** after an error. It exports filtered diagnostics rather than answer content; inspect it before sharing. A sent-request flag does not prove receipt by OpenAI. Cancellation or a lost reply cannot undo an already-sent request.
