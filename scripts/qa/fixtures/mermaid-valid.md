# Fixture — valid Mermaid diagram (DOC-001e.4, t_b99a4111)

Self-test fixture of `scripts/qa/validate-mermaid.mjs`. Exactly one block below is a diagram: the check
must render it and exit 0. Excluded from the repository-wide run (`scripts/qa/fixtures/**`).

~~~mermaid
flowchart LR
    A["Client"] -->|"JSON over HTTP"| B["Server"]
    B -.->|planned| C[("Database")]
~~~

The block below is a Markdown example *inside* a longer fence. Its inner mermaid fence is content, not a
diagram, so its broken syntax must not be rendered or reported.

````markdown
```mermaid
flowchart LR
    A -->|"never closed
```
````
