---
agent: FusiLoom Agent
description: Generate schema.yml documentation and dbt tests for a model.
tools:
  - dbtModel
  - dbtColumnLineage
---

Read the target model using `dbtModel` and inspect its column lineage with `dbtColumnLineage`. Generate a clean `schema.yml` block with accurate model/column descriptions and appropriate dbt tests (`not_null`, `unique`, `accepted_values`, `relationships`).
