import * as vscode from 'vscode';
import { DbtProjectGraph } from '../core/types';
import { analyzeColumnImpact, traceColumnLineage } from '../core/lineageGraph';

export function registerDbtLanguageModelTools(
  context: vscode.ExtensionContext,
  getGraph: () => DbtProjectGraph | undefined
): void {
  if (!vscode.lm || typeof vscode.lm.registerTool !== 'function') {
    return;
  }

  context.subscriptions.push(
    vscode.lm.registerTool<{ filter?: string }>('dbt_get_project_graph', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) {
          return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart('No dbt project loaded in workspace.'),
          ]);
        }

        const filter = options.input.filter?.toLowerCase();
        const nodes = Object.values(graph.nodes)
          .filter((n) => !filter || n.name.toLowerCase().includes(filter))
          .map((n) => ({
            name: n.name,
            type: n.type,
            layer: n.layer,
            materialization: n.materialization,
            refs: n.refs,
            sources: n.sources.map((s) => s.id),
            columns: n.columns.map((c) => c.name),
          }));

        return new vscode.LanguageModelToolResult([
          new vscode.LanguageModelTextPart(
            JSON.stringify(
              {
                projectName: graph.projectName,
                fusionCliAvailable: graph.fusionCliAvailable,
                nodes,
                modelEdges: graph.modelEdges,
              },
              null,
              2
            )
          ),
        ]);
      },
    }),

    vscode.lm.registerTool<{ modelName: string; columnName: string }>(
      'dbt_get_column_lineage',
      {
        async invoke(options) {
          const graph = getGraph();
          if (!graph) {
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart('No dbt project loaded.'),
            ]);
          }
          const trace = traceColumnLineage(
            graph,
            options.input.modelName,
            options.input.columnName
          );
          return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart(JSON.stringify(trace, null, 2)),
          ]);
        },
      }
    ),

    vscode.lm.registerTool<{ modelName: string; columnName: string }>(
      'dbt_impact_analysis',
      {
        async invoke(options) {
          const graph = getGraph();
          if (!graph) {
            return new vscode.LanguageModelToolResult([
              new vscode.LanguageModelTextPart('No dbt project loaded.'),
            ]);
          }
          const report = analyzeColumnImpact(
            graph,
            options.input.modelName,
            options.input.columnName
          );
          return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart(JSON.stringify(report, null, 2)),
          ]);
        },
      }
    ),

    vscode.lm.registerTool<{ modelName: string }>('dbt_read_model', {
      async invoke(options) {
        const graph = getGraph();
        const node = graph?.nodes[options.input.modelName];
        if (!node) {
          return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart(
              `Model '${options.input.modelName}' not found.`
            ),
          ]);
        }
        return new vscode.LanguageModelToolResult([
          new vscode.LanguageModelTextPart(
            JSON.stringify(
              {
                name: node.name,
                layer: node.layer,
                filePath: node.filePath,
                description: node.description,
                columns: node.columns,
                sql: node.sql,
              },
              null,
              2
            )
          ),
        ]);
      },
    }),

    vscode.lm.registerTool<Record<string, never>>('dbt_slim_ci_diff', {
      async invoke() {
        const graph = getGraph();
        if (!graph) {
          return new vscode.LanguageModelToolResult([
            new vscode.LanguageModelTextPart('No dbt project loaded.'),
          ]);
        }
        return new vscode.LanguageModelToolResult([
          new vscode.LanguageModelTextPart(
            JSON.stringify(
              graph.slimCiReport || {
                gitAvailable: false,
                modifiedModels: [],
                impactedModels: [],
                breakingChanges: [],
              },
              null,
              2
            )
          ),
        ]);
      },
    })
  );
}
