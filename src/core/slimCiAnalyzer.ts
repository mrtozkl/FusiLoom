import { execFile } from 'child_process';
import * as path from 'path';
import { promisify } from 'util';
import { BreakingColumnChange, DbtProjectGraph, SlimCiReport } from './types';
import { parseDbtModelSql } from './sqlColumnParser';
import { analyzeColumnImpact } from './lineageGraph';

const execFileAsync = promisify(execFile);

export async function analyzeSlimCi(
  graph: DbtProjectGraph
): Promise<SlimCiReport> {
  const modifiedModels = new Set<string>();
  const impactedModels = new Set<string>();
  const breakingChanges: BreakingColumnChange[] = [];
  const addedColumns: { model: string; column: string }[] = [];

  let gitRoot = graph.projectRoot;
  let gitAvailable = false;
  const changedFiles = new Set<string>();

  try {
    const { stdout: topLevel } = await execFileAsync(
      'git',
      ['rev-parse', '--show-toplevel'],
      { cwd: graph.projectRoot, timeout: 4000 }
    );
    gitRoot = topLevel.trim();
    gitAvailable = true;

    const { stdout: statusOut } = await execFileAsync(
      'git',
      ['status', '--porcelain'],
      { cwd: gitRoot, timeout: 4000 }
    );

    for (const line of statusOut.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const filePart = line.slice(3).trim().replace(/^"(.*)"$/, '$1');
      const absPath = path.resolve(gitRoot, filePart).toLowerCase();
      changedFiles.add(absPath);
    }
  } catch {
    return {
      modifiedModels: [],
      impactedModels: [],
      breakingChanges: [],
      addedColumns: [],
      gitAvailable: false,
    };
  }

  // Match changed .sql files to models in graph
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== 'model' || !node.filePath) {
      node.slimCiStatus = 'unchanged';
      continue;
    }

    if (changedFiles.has(path.resolve(node.filePath).toLowerCase())) {
      modifiedModels.add(node.id);
      node.slimCiStatus = 'modified';

      // Compare against HEAD version to detect removed/breaking columns
      try {
        const relToGit = path
          .relative(gitRoot, node.filePath)
          .replace(/\\/g, '/');
        const { stdout: prevSql } = await execFileAsync(
          'git',
          ['show', `HEAD:${relToGit}`],
          { cwd: gitRoot, timeout: 4000 }
        );

        const prevParsed = parseDbtModelSql(node.name, prevSql);
        const currColNames = new Set(
          node.columns.map((c) => c.name.toLowerCase())
        );
        const prevColNames = new Set(
          prevParsed.columns.map((c) => c.name.toLowerCase())
        );

        for (const prevCol of prevParsed.columns) {
          if (!currColNames.has(prevCol.name.toLowerCase())) {
            const impact = analyzeColumnImpact(graph, node.name, prevCol.name);
            breakingChanges.push({
              model: node.name,
              column: prevCol.name,
              reason: 'Column removed or renamed compared to git HEAD',
              downstreamImpactCount: impact.impactedModelsCount,
            });
          }
        }

        for (const currCol of node.columns) {
          if (!prevColNames.has(currCol.name.toLowerCase())) {
            addedColumns.push({ model: node.name, column: currCol.name });
          }
        }
      } catch {
        // File might be newly added (not in HEAD)
      }
    } else {
      node.slimCiStatus = 'unchanged';
    }
  }

  // Downstream BFS for state:modified+ using O(V + E) adjacency map
  const outgoingMap = new Map<string, string[]>();
  for (const edge of graph.modelEdges) {
    let list = outgoingMap.get(edge.from);
    if (!list) {
      list = [];
      outgoingMap.set(edge.from, list);
    }
    list.push(edge.to);
  }

  const queue = Array.from(modifiedModels);
  const visited = new Set<string>(queue);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const children = outgoingMap.get(curr) || [];
    for (const next of children) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
        if (!modifiedModels.has(next)) {
          impactedModels.add(next);
          if (graph.nodes[next]) {
            graph.nodes[next].slimCiStatus = 'impacted';
          }
        }
      }
    }
  }

  return {
    modifiedModels: Array.from(modifiedModels),
    impactedModels: Array.from(impactedModels),
    breakingChanges,
    addedColumns,
    gitAvailable,
  };
}
