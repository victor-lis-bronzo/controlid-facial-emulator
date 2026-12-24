> **Superseded in scope by [ADR 0003](0003-facial-readers-only-scope.md):** "full" coverage applies only to what the facial readers (iDFace / iDFace Max) expose.

# Full Access API route coverage, with hardware always mocked

[Original em português](0002-full-route-coverage-mocked-hardware.pt-BR.md)

The emulator exists to be a mockable RESTful back end: a client application that
would normally talk to the physical reader must be able to run against the
emulator without changes. The goal is therefore to cover **all** the routes
documented in the official Access API (the ~40 object types in
`create_objects`/`load_objects`/`modify_objects`/`destroy_objects` and the action
endpoints such as `execute_actions.fcgi`, `reboot.fcgi`, `gpio_state.fcgi`, etc.),
even when the logic behind them is hardware or biometrics that the emulator will
never really reproduce. In those cases the route exists and gives a plausible,
mocked response (see [ADR 0001](0001-access-api-fidelity-source-of-truth.md) for
what counts as a documented divergence and what counts as a bug).

Each new object gets a dedicated schema (Drizzle table + repository +
validation), following the pattern already used for `users`, `groups`, `portals`,
`time_zones` and `access_rules`, instead of a generic fallback store. This keeps
structural fidelity and code consistency, at the cost of more work per object.

**Consequences**: there is no longer a "permanently out of scope" category.
Every endpoint in the official documentation is, ultimately, a backlog item.
"Documented divergences" in the README still exists, but it only describes
simplified behavior of routes that **exist**, never the absence of a route.
