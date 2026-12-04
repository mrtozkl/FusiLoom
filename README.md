# FusiLoom

> **Local-first VS Code extension for dbt V2 / Fusion** — static SQL column-level lineage, interactive workflow DAG visualization, Slim CI diffing, inline data profiling, and Copilot Custom Agent integration.

![Local-First](https://img.shields.io/badge/architecture-local--first-10b981)
![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.95.0-38bdf8)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

![FusiLoom Screenshot](./resources/screenshot.jpg)

---

## Why FusiLoom?

Modern dbt projects rely on deep SQL transformations across staging, intermediate, and mart layers. **FusiLoom** brings dbt Cloud-grade developer experience directly into your local VS Code environment—with zero cloud lock-in and full offline support:

- **100% Local Static SQL & Jinja Column-Level Lineage (CLL):** Parses `{{ ref(...) }}`, `{{ source(...) }}`, `{{ config(...) }}`, CTE chains, `JOIN`s, `UNION`s, `SELECT *` expansion, and expression classifications (`direct`, `computed`, `aggregated`, `wildcard`) without requiring an active warehouse connection.
- **Hybrid dbt Fusion CLI Integration:** Automatically detects local `dbtf` / `dbt` CLI (including Python `.venv` / `venv` virtual environments) to run `dbt parse`, `dbt run`, and `dbt show`, enriching metadata from `target/manifest.json`.
- **Split-Screen Workflow & Lineage Layout:** Automatically opens your **SQL / Data Preview / Setup** tabs in the top 50% editor group and the **Workflow & Column Lineage** canvas in the bottom 50% editor group. Click any column to highlight its full upstream provenance and downstream impact.
- **Copilot Custom Agent (`FusiLoom Agent`) & Read-Only Tools:**
  - **Declarative Custom Agent (`FusiLoom Agent`):** Appears directly in VS Code Copilot Chat's agent selector with **12 read-only dbt tools** covering lineage, impact, catalog search, sources, governance audit, schema YAML, configs, and data preview.
  - **Prompt Slash Commands:** `/dbt-lineage`, `/dbt-impact`, `/dbt-tests`, `/dbt-audit`, and `/dbt-explain` with human-in-the-loop review before sending (`isPartialQuery: true`).
  - **Local LLM Fallback:** Supports OpenAI-compatible local endpoints (Ollama, LM Studio, vLLM) when Copilot is unavailable.
- **Inline Data Preview & Column Profiling:** Execute `dbt show` locally to inspect sample rows alongside per-column **Null %**, **Distinct Count**, and **Min/Max** stats (with static schema & SQL expression fallback when no warehouse CLI is configured).
- **Slim CI & Breaking Schema Diff (`state:modified+`):** Compares working-tree changes against `git HEAD` to highlight modified models, downstream impacted models, and removed/breaking columns before you push.
- **Local Data Catalog & Cross-Project Mesh:** Multi-root workspace support for `{{ ref('project', 'model') }}` mesh dependencies and a paginated, searchable catalog table.
- **Interactive Setup & Configuration Wizard:** Automatically prompts when `dbt` CLI is missing, letting you browse for `dbt.exe` / `dbtf`, check `profiles.yml`, and configure AI settings in one screen.
- **Built for Enterprise Scale:** $O(1)$ `WeakMap` adjacency indexing, event-loop yielding scanner, debounced file watcher, 120-node DAG windowing, and paginated Data Catalog—benchmarked on **3,000+ models** and **50,000+ column edges**.

---

## Installation

### From VSIX
```bash
code --install-extension fusiloom-0.1.2.vsix --force
```

### Build from Source
```bash
git clone <your-repo-url>
cd fusiloom
npm install
npm run build
npm test
npx vsce package --no-dependencies
```

---

## Quick Start

1. Open any workspace containing a `dbt_project.yml` (or try the included `sample-dbt-project/`).
2. The **FusiLoom: Workflow & Lineage** canvas opens automatically in the bottom half of the editor, while `.sql`, **Preview**, and **Setup** tabs open in the top half.
3. Click any column in the **Models & Sources** sidebar or inside a DAG node to trace its end-to-end column-level lineage.
4. Click **Ask Copilot** or use the CodeLens above any `.sql` file to prefill **FusiLoom Agent** in Copilot Chat, then press Enter to send.

---

## AI Agent Tools & Slash Commands (Read-Only)

All FusiLoom agent tools are **100% read-only**—they inspect your local dbt project without modifying files or mutating warehouse tables.

### Language Model Tools (Copilot Agent Mode)
- **`#dbtGraph`** (`dbt_get_project_graph`) — Lists models, sources, layers, and dependency counts across the project.
- **`#dbtSearchCatalog`** (`dbt_search_catalog`) — Searches models, sources, descriptions, and columns by keyword or dbt layer.
- **`#dbtSources`** (`dbt_get_sources`) — Lists all defined dbt sources, schemas/databases, columns, and downstream consuming models.
- **`#dbtNeighbors`** (`dbt_get_model_neighbors`) — Shows direct upstream parents and downstream children for any model (including cross-project mesh refs).
- **`#dbtColumnLineage`** (`dbt_get_column_lineage`) — Traces end-to-end upstream origins and downstream consumers for any `model.column`.
- **`#dbtImpact`** (`dbt_impact_analysis`) — Evaluates which downstream models and columns break if a column is renamed or removed.
- **`#dbtModel`** (`dbt_read_model`) — Reads a model's raw SQL, materialization, detected columns, and transformation types.
- **`#dbtSchemaYaml`** (`dbt_get_schema_yaml`) — Looks up existing `schema.yml` / `sources.yml` documentation and test definitions.
- **`#dbtAudit`** (`dbt_audit_coverage`) — Audits model/column documentation coverage percentage and flags orphan non-mart models.
- **`#dbtSlimCi`** (`dbt_slim_ci_diff`) — Reports git-modified models, `state:modified+` impacted models, and breaking column removals vs `HEAD`.
- **`#dbtPreview`** (`dbt_preview_model`) — Runs read-only `dbt show` to return sample rows and column profiling stats (`null%`, `distinctCount`, `min/max`).
- **`#dbtConfig`** (`dbt_read_project_config`) — Reads `dbt_project.yml` and active `profiles.yml` target details (with passwords/tokens redacted).
- **`#dbtDraftSchema`** (`dbt_draft_schema_tests`) — Infers column descriptions and dbt tests (`unique`, `not_null`, `relationships`) from column lineage and produces a `schema.yml` draft.
- **`#dbtApplySchema`** (`dbt_apply_schema_yaml`) — Merges a generated `schema.yml` block into the model's `schema.yml` file (prompts the user for approval before writing).

### Slash Commands (Copilot Chat)
- **`/dbt-lineage`** — Trace end-to-end column-level lineage and transformation steps for a column.
- **`/dbt-impact`** — Analyze breaking downstream impact and Slim CI `state:modified+` scope.
- **`/dbt-explain`** — Explain a model's SQL logic, upstream sources, and downstream consumers.
- **`/dbt-audit`** — Run a read-only documentation coverage and orphan-model governance audit.
- **`/dbt-tests`** — Draft `schema.yml` descriptions and dbt tests (`not_null`, `unique`, `relationships`) for a model.

---

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `fusiloom.cliPath` | `"dbt"` | Path to local `dbt` or `dbtf` Fusion CLI executable (auto-detects `.venv` / `venv` on Windows/Unix). |
| `fusiloom.aiProvider` | `"auto"` | AI provider: `"auto"` (Copilot with local LLM fallback), `"copilot"`, or `"local-llm"`. |
| `fusiloom.localLlmEndpoint` | `"http://localhost:11434/v1/chat/completions"` | OpenAI-compatible local LLM endpoint (Ollama, LM Studio, vLLM). |
| `fusiloom.localLlmModel` | `"qwen2.5-coder:7b"` | Model identifier used for the local LLM endpoint. |

---

## Commands

- `fusiloom.openWorkflow` — Open the Workflow, Data Catalog & Slim CI GUI
- `fusiloom.showColumnLineage` — Trace column-level lineage for the column under cursor
- `fusiloom.previewModel` — Preview rows & profile columns via local `dbt show`
- `fusiloom.runSlimCi` — Run `dbt run --select` on `modified+` models detected via git
- `fusiloom.openLocalAgent` — Prefill **FusiLoom Agent** in VS Code Copilot Chat
- `fusiloom.openSetup` — Open the **Setup & Configuration** wizard
- `fusiloom.runCliParse` — Run local `dbt parse` and refresh the lineage graph

---

## Development & Testing

```bash
npm run typecheck    # TypeScript type checking
npm run build        # Bundle extension host & webviews with esbuild
npm run build:tests  # Compile unit tests
npm test             # Run Node test runner (node --test)
```

---

## Roadmap

See `TODO.md` for upcoming Phase 2 features (Execution Timeline & Bottleneck Heatmap from `run_results.json`, Semantic Layer MetricFlow explorer, and one-click `schema.yml` test generation).

## Contributing

Contributions, bug reports, and pull requests are welcome! Please run `npm run typecheck`, `npm run build`, and `npm test` before submitting changes.

## License

MIT
