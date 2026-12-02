import * as path from 'path';
import { DbtProjectGraph } from '../core/types';
import { analyzeColumnImpact, traceColumnLineage } from '../core/lineageGraph';

export function buildDbtAgentContext(
  graph: DbtProjectGraph | undefined,
  promptText: string,
  activeFilePath?: string
): string {
  if (!graph) {
    return 'No dbt project is currently loaded in the workspace.';
  }

  const lines: string[] = [
    `Project: ${graph.projectName}`,
    `Engine: ${graph.fusionCliAvailable ? `dbt Fusion CLI (${graph.fusionVersion})` : 'Local Static SQL Parser'}`,
    `Models & Sources (${Object.keys(graph.nodes).length}):`,
  ];

  for (const node of Object.values(graph.nodes)) {
    const colNames = node.columns.map((c) => c.name).join(', ');
    lines.push(`- ${node.name} [${node.layer}] (${colNames})`);
  }

  // Include SQL of active file or any model mentioned in the prompt
  const lowerPrompt = promptText.toLowerCase();
  const activeBase = activeFilePath
    ? path.basename(activeFilePath, '.sql').toLowerCase()
    : '';

  for (const node of Object.values(graph.nodes)) {
    const isMentioned =
      lowerPrompt.includes(node.name.toLowerCase()) ||
      (activeBase && node.name.toLowerCase() === activeBase);

    if (isMentioned && node.sql) {
      lines.push(`\n--- SQL for ${node.name} ---\n${node.sql}`);

      // Check if any column of this model is mentioned
      for (const col of node.columns) {
        if (lowerPrompt.includes(col.name.toLowerCase())) {
          const trace = traceColumnLineage(graph, node.name, col.name);
          const impact = analyzeColumnImpact(graph, node.name, col.name);
          lines.push(
            `\nColumn Lineage for ${node.name}.${col.name}:`,
            `Upstream edges: ${JSON.stringify(trace.upstreamEdges)}`,
            `Downstream impact (${impact.impactedModelsCount} models): ${JSON.stringify(impact.impactedColumns)}`
          );
        }
      }
    }
  }

  return lines.join('\n');
}
