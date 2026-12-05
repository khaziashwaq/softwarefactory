# QA workflow

How a change is verified before a human reviews it.

1. **Automated checks first.** Related unit tests, lint and type checks must pass before review. A failing check is fixed at its cause.
2. **Review against the spec.** Reviewers judge the diff against the acceptance criteria, not against their own preferences. Blocking findings are fixed; low-severity notes are reported in the PR.
3. **Browser verification for user-visible changes.** When the change is observable in a browser, each scenario in the spec is executed against the running app: perform the user's steps, compare the rendered result with the expected result, and record a pass or fail with what was observed. Screenshots support visual claims.
4. **Never pass what was not seen.** A scenario that could not be reached because of login, data or environment problems is a failure or "not run", never a pass.
5. **Regression awareness.** Check neighbouring behaviour the change could affect: the same component in other states, other consumers of shared code, and print or responsive variants where relevant.
6. **Evidence for the reviewer.** The draft PR lists checks run, findings fixed or still open, browser results, and anything that could not be verified. A human decides whether to merge.
