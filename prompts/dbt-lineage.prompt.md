---
agent: FusiLoom Agent
description: Trace end-to-end column-level lineage for a dbt model and column.
tools:
  - dbtColumnLineage
  - dbtModel
---

Trace the complete upstream and downstream column-level lineage for the requested dbt model and column using `dbtColumnLineage`. Explain each transformation step (`direct`, `computed`, `aggregated`, `wildcard`) clearly.
