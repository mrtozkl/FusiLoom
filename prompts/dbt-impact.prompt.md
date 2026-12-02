---
agent: FusiLoom Agent
description: Analyze breaking downstream impact and Slim CI state for a dbt column or model.
tools:
  - dbtImpact
  - dbtSlimCi
---

Run `dbtImpact` and `dbtSlimCi` to identify all downstream models and columns that would be affected by modifying or removing the specified column or model.
