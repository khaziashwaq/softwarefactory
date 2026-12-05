# Developer workflow

How the agents work on any repository. The repository's own guidance files (AGENTS.md, CONTRIBUTING.md and similar) take precedence wherever they differ.

1. **Read before editing.** Read the relevant code, its callers and its existing tests before changing anything. Follow local architecture, naming and style.
2. **Smallest coherent change.** Implement what the ticket asks and nothing else. No speculative layers, options, fallbacks or dependency changes. Keep unrelated cleanup out of the change.
3. **Respect boundaries.** Preserve authorization, tenant, user and data-ownership checks. Shared code stays shared: assess every consumer before changing it.
4. **Tests protect behaviour.** Add or update tests for changed business rules, validation, state transitions and failure paths, with expected values derived from the domain rule. Do not add tests that restate the implementation or assert constants. Never weaken, skip or delete a test, lint rule or threshold to make a check pass.
5. **Keep files small.** Follow the repository's file-size guidance; split by responsibility when a file grows.
6. **Run the narrowest check first,** then the checks the repository requires for the affected area.
7. **Do not publish.** Do not commit, push, change CI or build configuration, or modify dependency manifests unless the ticket requires it. The workflow commits and opens the draft PR after checks, review and browser verification.
8. **Report honestly.** If something could not be done or verified, say so in the final message rather than implying it was.
