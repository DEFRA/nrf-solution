# Examples

A single-repo PR:

```
[NRF2-1302](https://eaflood.atlassian.net/browse/NRF2-1302) - part 1 of 2 in a stack.

## Summary

- Continuing from the review page now recalculates the levy via the impact assessor and saves it to the session.
- Any impact assessor failure is logged and shown as the 500 page.
- The impact assessor URL and API key move to an `impactAssessor` config group; env var names are unchanged.

## Notes

- The redirect target is built in the next PR, so it 404s until that merges. Release them together.

## Merge Danger
**Reversible change:** yes
**Blast Radius:** High - users can't get past the quote journey's levy step if the impact assessor is down
```

A cross-repo PR, with the footer above the `Depends-On` lines:

```
[NRF2-1302](https://eaflood.atlassian.net/browse/NRF2-1302) - journey tests for the accept levy page.

## Summary

- Adds two scenarios covering the accept levy page.

## Merge Danger
**Reversible change:** yes
**Blast Radius:** Low - test code only

Generated with Claude Code

Depends-On: https://github.com/DEFRA/nrf-frontend/pull/544
Depends-On: https://github.com/DEFRA/nrf-backend/pull/412
```
