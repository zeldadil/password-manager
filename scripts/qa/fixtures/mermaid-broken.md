# Fixture — broken Mermaid diagram (DOC-001e.4, t_b99a4111)

Self-test fixture of `scripts/qa/validate-mermaid.mjs`. The diagram below is broken on purpose: the edge
label is never closed and the last edge has no target. The check must exit 1 and name this block.
Excluded from the repository-wide run (`scripts/qa/fixtures/**`).

```mermaid
flowchart LR
    A["Client"] -->|"unclosed label| B["Server"]
    B -->
```
