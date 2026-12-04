---
agent: FusiLoom Agent
description: Generate schema.yml documentation and dbt tests for a model using column-level lineage, and optionally apply them.
tools:
  - dbtDraftSchema
  - dbtModel
  - dbtColumnLineage
  - dbtSchemaYaml
  - dbtApplySchema
---

1. Call `dbtDraftSchema` (and `dbtModel` if needed) for the target dbt model.
2. Refine the inferred model/column descriptions so they are clear and business-focused, keeping the inferred `unique`, `not_null`, and `relationships` tests (and adding `accepted_values` where appropriate).
3. Present the resulting `version: 2` YAML snippet clearly, and call `dbtApplySchema` to merge it into `schema.yml` (VS Code will ask the user for confirmation before writing).
