# The official Access API as the single source of truth for fidelity

[Original em português](0001-access-api-fidelity-source-of-truth.pt-BR.md)

For each `.fcgi` endpoint and payload, the emulator has to decide what counts
as "correct". We decided that the [official Control iD Access API
documentation](https://www.controlid.com.br/docs/access-api-pt/) (complemented
by the official examples in `controlid/integracao`) is the only source of truth
for paths, methods, field names and payload shapes. The developer's intuition
and behavior inferred by reverse engineering physical hardware are not. Every
deliberate divergence from this source must be explicitly documented in the
"Documented divergences" section of `README.md`. An undocumented divergence is
treated as a bug, not as design.

**Consequences**: an endpoint or field with no traceable match in the official
documentation (or in the integration examples) must not be added to the `.fcgi`
surface without first becoming an entry in "Documented divergences". This is the
review criterion for any PR that touches `api/src/routes/fcgi/`.
