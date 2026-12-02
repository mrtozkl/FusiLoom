import {
  ColumnEdge,
  ColumnLineageTrace,
  DbtProjectGraph,
  InvolvedColumn,
} from './types';

function colKey(model: string, column: string): string {
  return `${model.toLowerCase()}::${column.toLowerCase()}`;
}

interface ColumnAdjacencyIndex {
  incoming: Map<string, ColumnEdge[]>;
  outgoing: Map<string, ColumnEdge[]>;
}

const indexCache = new WeakMap<DbtProjectGraph, ColumnAdjacencyIndex>();

function getAdjacencyIndex(graph: DbtProjectGraph): ColumnAdjacencyIndex {
  const cached = indexCache.get(graph);
  if (cached) return cached;

  const incoming = new Map<string, ColumnEdge[]>();
  const outgoing = new Map<string, ColumnEdge[]>();

  for (const edge of graph.columnEdges) {
    const toKey = colKey(edge.toModel, edge.toColumn);
    let inList = incoming.get(toKey);
    if (!inList) {
      inList = [];
      incoming.set(toKey, inList);
    }
    inList.push(edge);

    const fromKey = colKey(edge.fromModel, edge.fromColumn);
    let outList = outgoing.get(fromKey);
    if (!outList) {
      outList = [];
      outgoing.set(fromKey, outList);
    }
    outList.push(edge);
  }

  const index = { incoming, outgoing };
  indexCache.set(graph, index);
  return index;
}

export function traceColumnLineage(
  graph: DbtProjectGraph,
  targetModel: string,
  targetColumn: string
): ColumnLineageTrace {
  const upstreamEdges: ColumnEdge[] = [];
  const downstreamEdges: ColumnEdge[] = [];
  const involvedNodes = new Set<string>([targetModel]);
  const involvedColsMap = new Map<string, InvolvedColumn>();

  involvedColsMap.set(colKey(targetModel, targetColumn), {
    model: targetModel,
    column: targetColumn,
    role: 'target',
  });

  const index = getAdjacencyIndex(graph);

  // Upstream BFS
  const upQueue: { model: string; column: string }[] = [
    { model: targetModel, column: targetColumn },
  ];
  const upVisited = new Set<string>([colKey(targetModel, targetColumn)]);

  while (upQueue.length > 0) {
    const curr = upQueue.shift()!;
    const incoming = index.incoming.get(colKey(curr.model, curr.column)) || [];

    for (const edge of incoming) {
      upstreamEdges.push(edge);
      involvedNodes.add(edge.fromModel);
      const key = colKey(edge.fromModel, edge.fromColumn);
      if (!involvedColsMap.has(key)) {
        involvedColsMap.set(key, {
          model: edge.fromModel,
          column: edge.fromColumn,
          role: 'upstream',
          transformation: edge.transformation,
          expression: edge.expression,
        });
      }
      if (!upVisited.has(key)) {
        upVisited.add(key);
        upQueue.push({ model: edge.fromModel, column: edge.fromColumn });
      }
    }
  }

  // Downstream BFS
  const downQueue: { model: string; column: string }[] = [
    { model: targetModel, column: targetColumn },
  ];
  const downVisited = new Set<string>([colKey(targetModel, targetColumn)]);

  while (downQueue.length > 0) {
    const curr = downQueue.shift()!;
    const outgoing = index.outgoing.get(colKey(curr.model, curr.column)) || [];

    for (const edge of outgoing) {
      downstreamEdges.push(edge);
      involvedNodes.add(edge.toModel);
      const key = colKey(edge.toModel, edge.toColumn);
      if (!involvedColsMap.has(key)) {
        involvedColsMap.set(key, {
          model: edge.toModel,
          column: edge.toColumn,
          role: 'downstream',
          transformation: edge.transformation,
          expression: edge.expression,
        });
      }
      if (!downVisited.has(key)) {
        downVisited.add(key);
        downQueue.push({ model: edge.toModel, column: edge.toColumn });
      }
    }
  }

  return {
    targetModel,
    targetColumn,
    upstreamEdges,
    downstreamEdges,
    involvedNodes: Array.from(involvedNodes),
    involvedColumns: Array.from(involvedColsMap.values()),
  };
}

export interface ImpactAnalysisReport {
  sourceModel: string;
  sourceColumn: string;
  impactedModelsCount: number;
  impactedColumnsCount: number;
  impactedColumns: {
    model: string;
    column: string;
    transformation: string;
    expression?: string;
    layer: string;
  }[];
}

export function analyzeColumnImpact(
  graph: DbtProjectGraph,
  modelName: string,
  columnName: string
): ImpactAnalysisReport {
  const trace = traceColumnLineage(graph, modelName, columnName);
  const impactedModels = new Set<string>();
  const impactedColumns: ImpactAnalysisReport['impactedColumns'] = [];

  for (const edge of trace.downstreamEdges) {
    impactedModels.add(edge.toModel);
    const node = graph.nodes[edge.toModel];
    impactedColumns.push({
      model: edge.toModel,
      column: edge.toColumn,
      transformation: edge.transformation,
      expression: edge.expression,
      layer: node?.layer || 'other',
    });
  }

  return {
    sourceModel: modelName,
    sourceColumn: columnName,
    impactedModelsCount: impactedModels.size,
    impactedColumnsCount: impactedColumns.length,
    impactedColumns,
  };
}
