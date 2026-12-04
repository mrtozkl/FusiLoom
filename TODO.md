# FusiLoom — Feature Roadmap (dbt Cloud Parity on Local)

## Phase 1 (Completed)
- [x] **1. Inline SQL Preview & Column Profiling**
  - Run `dbt show --select <model> --limit 50 --output json` locally
  - Interactive Data Preview Grid webview panel
  - Per-column profiling stats (Null %, Distinct count, Min/Max)
  - Trigger from Workflow DAG node button and SQL editor CodeLens
- [x] **2. Slim CI & Breaking Schema Diff (`git diff` + `state:modified+`)**
  - Detect modified `.sql` files via local `git`
  - Compute `modified+` (modified + all downstream impacted models)
  - Compare current columns vs `HEAD` to flag removed/breaking columns
  - Highlight modified & impacted nodes in Workflow DAG + `Run Modified+` command
- [x] **4. Lokal Data Catalog & Cross-Project Mesh**
  - Multi-root / multi-project `dbt_project.yml` scanning
  - Cross-project `{{ ref('project', 'model') }}` edge resolution
  - Searchable Data Catalog view inside the GUI (descriptions, materializations, columns, mesh links)

## Phase 2 (Planned)
- [ ] **3. Execution Timeline & Bottleneck Heatmap**
  - Parse `target/run_results.json` and `target/sources.json`
  - Color-code DAG nodes by execution duration and show test/freshness badges
- [ ] **5. Semantic Layer (MetricFlow) Explorer**
  - Parse `semantic_models` & `metrics` YAML files and visualize metric-to-column lineage
- [x] **6. Auto-Documentation & Schema Test Generator (`FusiLoom Agent`)**
  - Lineage-backed test inference (`unique`, `not_null`, `relationships`) & `schema.yml` merger
  - `#dbtDraftSchema` (read-only) & `#dbtApplySchema` (human-approved WorkspaceEdit) tools + `/dbt-tests` prompt
