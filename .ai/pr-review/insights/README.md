# Review insights

What the `review-nrf-code` skill finds, so rules are changed from patterns across many reviews rather than one.

- `findings.jsonl`: one line per finding, with its classification.
- `reviews.jsonl`: one line per review, including those that found nothing.
- `outcomes.jsonl`: what authors did about findings posted on PRs.

`scripts/record-findings.js` appends to the first two when the skill runs, leaving them changed in your nrf-solution checkout. Commit them now and then: git keeps both sides' lines when merging, so they don't conflict. Don't edit them by hand.
