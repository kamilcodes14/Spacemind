# Workspace validate failures (pre-existing on main)

Source of truth: GitHub Actions **Validate workspace** on `main`.

## Evidence

| Run | Commit | Result |
|-----|--------|--------|
| [48423951108](https://github.com/kamilcodes14/Spacemind/actions/runs/48423951108) | `437a88d645df` | `npm test` **failure** |
| [47884719193](https://github.com/kamilcodes14/Spacemind/actions/runs/47884719193) | `7885ea203926` | `npm test` **failure** |

PR #34 (`fix/acceptance-baseline-regressions`) documents the same baseline as **168/171 Node tests passing** (three failures) at `7885ea203926` and proposes fixes for:

1. Over-escaped astronomy / freshness routing regexes
2. Astronomy follow-up pipeline test alignment
3. Over-escaped Wikipedia fallback URL assertion

## Ownership

These failures are **pre-existing on main**. They are **not** introduced by Grok science foundation branches. They must **not** be skipped or marked xfail in science PRs. Resolution belongs to PR #34 (or a follow-up on that routing/acceptance workstream).

## How to re-confirm

```bash
npm ci
npm test
```
