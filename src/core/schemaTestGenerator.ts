import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { DbtNode, DbtProjectGraph } from './types';
import { traceColumnLineage } from './lineageGraph';

export interface InferredColumnTest {
  columnName: string;
  suggestedDescription: string;
  tests: Array<string | { relationships: { to: string; field: string } }>;
  upstreamOrigin?: string;
}

export interface SchemaYamlDraft {
  modelName: string;
  targetSchemaPath: string;
  modelDescription: string;
  columns: InferredColumnTest[];
  yamlSnippet: string;
}

export function inferColumnTestsAndDocs(
  graph: DbtProjectGraph,
  node: DbtNode
): InferredColumnTest[] {
  return node.columns.map((col, idx) => {
    const lower = col.name.toLowerCase();
    const trace = traceColumnLineage(graph, node.name, col.name);
    const firstUpstream = trace.upstreamEdges[0];
    const upstreamOrigin = firstUpstream
      ? `${firstUpstream.fromModel}.${firstUpstream.fromColumn}`
      : undefined;

    const tests: Array<string | { relationships: { to: string; field: string } }> = [];

    const isPrimaryKeyCandidate =
      idx === 0 && (lower === 'id' || lower.endsWith('_id'));
    const isForeignKeyCandidate =
      idx > 0 && lower.endsWith('_id');

    if (isPrimaryKeyCandidate) {
      tests.push('unique', 'not_null');
    } else if (
      lower.includes('email') ||
      lower.includes('status') ||
      lower.endsWith('_date') ||
      lower.endsWith('_at')
    ) {
      tests.push('not_null');
    }

    if (
      isForeignKeyCandidate &&
      firstUpstream &&
      graph.nodes[firstUpstream.fromModel]?.type === 'model'
    ) {
      tests.push('not_null', {
        relationships: {
          to: `ref('${firstUpstream.fromModel}')`,
          field: firstUpstream.fromColumn,
        },
      });
    }

    const suggestedDescription =
      col.description ||
      (upstreamOrigin
        ? `Derived (${col.transformation}) from ${upstreamOrigin}.`
        : `${col.name} (${col.transformation}).`);

    return {
      columnName: col.name,
      suggestedDescription,
      tests,
      upstreamOrigin,
    };
  });
}

export function generateSchemaYamlDraft(
  graph: DbtProjectGraph,
  modelName: string
): SchemaYamlDraft | undefined {
  const node = graph.nodes[modelName];
  if (!node || node.type !== 'model') return undefined;

  const modelDir = node.filePath
    ? path.dirname(node.filePath)
    : path.join(graph.projectRoot, 'models');
  const targetSchemaPath = path.join(modelDir, 'schema.yml');

  const modelDescription =
    node.description ||
    `${node.layer.toUpperCase()} model ${node.name} (${node.materialization || 'view'}).`;

  const columns = inferColumnTestsAndDocs(graph, node);

  const modelEntry = {
    name: node.name,
    description: modelDescription,
    columns: columns.map((c) => {
      const colObj: Record<string, unknown> = {
        name: c.columnName,
        description: c.suggestedDescription,
      };
      if (c.tests.length > 0) {
        colObj.tests = c.tests;
      }
      return colObj;
    }),
  };

  const yamlSnippet = yaml.dump(
    { version: 2, models: [modelEntry] },
    { lineWidth: 100, noRefs: true }
  );

  return {
    modelName: node.name,
    targetSchemaPath,
    modelDescription,
    columns,
    yamlSnippet,
  };
}

export function mergeModelIntoSchemaYaml(
  existingYamlContent: string | undefined,
  modelYamlSnippet: string
): string {
  const incoming = yaml.load(modelYamlSnippet) as {
    version?: number;
    models?: Array<{ name?: string }>;
  };
  const incomingModel = incoming?.models?.[0];
  if (!incomingModel?.name) {
    return modelYamlSnippet;
  }

  if (!existingYamlContent || !existingYamlContent.trim()) {
    return yaml.dump(
      { version: 2, models: [incomingModel] },
      { lineWidth: 100, noRefs: true }
    );
  }

  const existing = (yaml.load(existingYamlContent) as {
    version?: number;
    models?: Array<{ name?: string }>;
    sources?: unknown[];
  }) || { version: 2 };

  const models = Array.isArray(existing.models) ? [...existing.models] : [];
  const idx = models.findIndex(
    (m) => m.name?.toLowerCase() === incomingModel.name!.toLowerCase()
  );

  if (idx >= 0) {
    models[idx] = incomingModel;
  } else {
    models.push(incomingModel);
  }

  const merged: Record<string, unknown> = {
    version: existing.version || 2,
  };
  if (existing.sources) {
    merged.sources = existing.sources;
  }
  merged.models = models;

  return yaml.dump(merged, { lineWidth: 100, noRefs: true });
}
