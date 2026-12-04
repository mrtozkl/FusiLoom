import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import {
  ColumnEdge,
  ColumnNode,
  DbtLayer,
  DbtNode,
  DbtProjectGraph,
  ModelEdge,
} from './types';
import { extractRefsAndSources, parseDbtModelSql } from './sqlColumnParser';
import { detectFusionCli } from './fusionCliBridge';
import { analyzeSlimCi } from './slimCiAnalyzer';

interface YamlSchemaFile {
  sources?: Array<{
    name?: string;
    database?: string;
    schema?: string;
    description?: string;
    tables?: Array<{
      name?: string;
      description?: string;
      columns?: Array<{
        name?: string;
        data_type?: string;
        description?: string;
        tests?: unknown[];
      }>;
    }>;
  }>;
  models?: Array<{
    name?: string;
    description?: string;
    columns?: Array<{
      name?: string;
      data_type?: string;
      description?: string;
      tests?: unknown[];
    }>;
  }>;
}

interface ManifestNode {
  name?: string;
  resource_type?: string;
  description?: string;
  columns?: Record<
    string,
    { name?: string; data_type?: string; description?: string }
  >;
  compiled_code?: string;
  raw_code?: string;
}

function walkFiles(dir: string, extFilter: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'target') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, extFilter));
    } else if (extFilter.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

export function inferModelLayer(modelName: string, filePath?: string): DbtLayer {
  const lowerName = modelName.toLowerCase();
  const lowerPath = (filePath || '').toLowerCase().replace(/\\/g, '/');

  if (lowerName.startsWith('stg_') || lowerPath.includes('/staging/')) {
    return 'staging';
  }
  if (lowerName.startsWith('int_') || lowerPath.includes('/intermediate/')) {
    return 'intermediate';
  }
  if (
    lowerName.startsWith('fct_') ||
    lowerName.startsWith('dim_') ||
    lowerName.startsWith('mrt_') ||
    lowerPath.includes('/marts/') ||
    lowerPath.includes('/mart/')
  ) {
    return 'mart';
  }
  return 'other';
}

export async function scanDbtProject(
  projectRoot: string,
  cliPath = 'dbt'
): Promise<DbtProjectGraph> {
  return scanDbtProjects([projectRoot], cliPath);
}

export async function scanDbtProjects(
  projectRoots: string[],
  cliPath = 'dbt'
): Promise<DbtProjectGraph> {
  const primaryRoot = projectRoots[0];
  const nodes: Record<string, DbtNode> = {};
  const modelEdges: ModelEdge[] = [];
  const columnEdges: ColumnEdge[] = [];
  const projectNames: string[] = [];

  const rawModels = new Map<
    string,
    {
      name: string;
      projectName: string;
      filePath: string;
      rawSql: string;
      refs: string[];
      manifestNode?: ManifestNode;
      yamlMeta?: { description?: string; columns: ColumnNode[] };
    }
  >();

  for (const projectRoot of projectRoots) {
    const projectYmlPath = path.join(projectRoot, 'dbt_project.yml');
    let projectName = path.basename(projectRoot);
    let modelPaths = ['models'];

    if (fs.existsSync(projectYmlPath)) {
      try {
        const parsed = yaml.load(fs.readFileSync(projectYmlPath, 'utf8')) as Record<
          string,
          unknown
        >;
        if (parsed && typeof parsed.name === 'string') {
          projectName = parsed.name;
        }
        if (parsed && Array.isArray(parsed['model-paths'])) {
          modelPaths = parsed['model-paths'].filter(
            (p): p is string => typeof p === 'string'
          );
        }
      } catch {
        // Ignore malformed yaml
      }
    }
    projectNames.push(projectName);

    const yamlModelMeta = new Map<
      string,
      { description?: string; columns: ColumnNode[] }
    >();

    // 1. Scan YAML files for sources & model metadata
    const yamlFiles: string[] = [];
    for (const mp of modelPaths) {
      yamlFiles.push(...walkFiles(path.join(projectRoot, mp), ['.yml', '.yaml']));
    }

    for (const yFile of yamlFiles) {
      try {
        const doc = yaml.load(fs.readFileSync(yFile, 'utf8')) as YamlSchemaFile;
        if (!doc) continue;

        if (Array.isArray(doc.sources)) {
          for (const src of doc.sources) {
            if (!src.name || !Array.isArray(src.tables)) continue;
            for (const tbl of src.tables) {
              if (!tbl.name) continue;
              const id = `${src.name}.${tbl.name}`;
              const columns: ColumnNode[] = (tbl.columns || [])
                .filter((c) => Boolean(c.name))
                .map((c) => ({
                  name: c.name!,
                  dataType: c.data_type,
                  description: c.description,
                  transformation: 'source',
                }));

              nodes[id] = {
                id,
                name: id,
                type: 'source',
                layer: 'source',
                projectName,
                filePath: yFile,
                schema: src.schema || src.name,
                database: src.database,
                description: tbl.description || src.description,
                columns,
                refs: [],
                sources: [],
              };
            }
          }
        }

        if (Array.isArray(doc.models)) {
          for (const m of doc.models) {
            if (!m.name) continue;
            const cols: ColumnNode[] = (m.columns || [])
              .filter((c) => Boolean(c.name))
              .map((c) => ({
                name: c.name!,
                dataType: c.data_type,
                description: c.description,
                tests: Array.isArray(c.tests)
                  ? c.tests.map((t) =>
                      typeof t === 'string'
                        ? t
                        : typeof t === 'object' && t !== null
                          ? Object.keys(t)[0] || 'custom'
                          : String(t)
                    )
                  : undefined,
                transformation: 'direct',
              }));
            yamlModelMeta.set(m.name, {
              description: m.description,
              columns: cols,
            });
          }
        }
      } catch {
        // Ignore malformed yaml file
      }
    }

    // 2. Optionally load target/manifest.json
    const manifestPath = path.join(projectRoot, 'target', 'manifest.json');
    const manifestNodesByName = new Map<string, ManifestNode>();
    if (fs.existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          nodes?: Record<string, ManifestNode>;
          sources?: Record<string, ManifestNode>;
        };
        for (const mNode of Object.values(manifest.nodes || {})) {
          if (mNode.resource_type === 'model' && mNode.name) {
            manifestNodesByName.set(mNode.name, mNode);
          }
        }
      } catch {
        // Ignore invalid manifest
      }
    }

    // 3. Scan SQL files
    const sqlFiles: string[] = [];
    for (const mp of modelPaths) {
      sqlFiles.push(...walkFiles(path.join(projectRoot, mp), ['.sql']));
    }

    for (const sFile of sqlFiles) {
      const modelName = path.basename(sFile, '.sql');
      const rawSql = fs.readFileSync(sFile, 'utf8');
      const { refs, sources } = extractRefsAndSources(rawSql);

      for (const s of sources) {
        if (!nodes[s.id]) {
          nodes[s.id] = {
            id: s.id,
            name: s.id,
            type: 'source',
            layer: 'source',
            projectName,
            schema: s.sourceName,
            columns: [],
            refs: [],
            sources: [],
          };
        }
      }

      rawModels.set(modelName, {
        name: modelName,
        projectName,
        filePath: sFile,
        rawSql,
        refs,
        manifestNode: manifestNodesByName.get(modelName),
        yamlMeta: yamlModelMeta.get(modelName),
      });
    }
  }

  // 4. Topological sort across all projects (enables Cross-Project Mesh SELECT * resolution!)
  const orderedModelNames = topoSortModels(rawModels);

  const upstreamColsByModel: Record<string, string[]> = {};
  for (const [id, node] of Object.entries(nodes)) {
    if (node.type === 'source') {
      upstreamColsByModel[id] = node.columns.map((c) => c.name);
    }
  }

  let parsedCount = 0;
  for (const modelName of orderedModelNames) {
    parsedCount++;
    if (parsedCount % 200 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const info = rawModels.get(modelName)!;
    const mManifest = info.manifestNode;
    const parsed = parseDbtModelSql(modelName, info.rawSql, upstreamColsByModel);
    const yMeta = info.yamlMeta;

    const mergedColumns = mergeColumnMetadata(
      parsed.columns,
      yMeta?.columns || [],
      mManifest?.columns
    );

    upstreamColsByModel[modelName] = mergedColumns.map((c) => c.name);

    nodes[modelName] = {
      id: modelName,
      name: modelName,
      type: 'model',
      layer: inferModelLayer(modelName, info.filePath),
      projectName: info.projectName,
      filePath: info.filePath,
      sql: info.rawSql,
      description: yMeta?.description || mManifest?.description,
      materialization: parsed.materialization || 'view',
      columns: mergedColumns,
      refs: parsed.refs,
      crossProjectRefs: parsed.crossProjectRefs,
      sources: parsed.sources,
    };

    for (const refModel of parsed.refs) {
      modelEdges.push({
        id: `${refModel}->${modelName}`,
        from: refModel,
        to: modelName,
      });
    }
    for (const src of parsed.sources) {
      modelEdges.push({
        id: `${src.id}->${modelName}`,
        from: src.id,
        to: modelName,
      });
    }

    columnEdges.push(...parsed.columnEdges);
  }

  // Ensure any source columns inferred by downstream SQL references are added if source had empty columns
  for (const edge of columnEdges) {
    const srcNode = nodes[edge.fromModel];
    if (
      srcNode &&
      srcNode.type === 'source' &&
      !srcNode.columns.some(
        (c) => c.name.toLowerCase() === edge.fromColumn.toLowerCase()
      )
    ) {
      srcNode.columns.push({
        name: edge.fromColumn,
        transformation: 'source',
      });
    }
  }

  const cliStatus = await detectFusionCli(cliPath, primaryRoot);

  const graph: DbtProjectGraph = {
    projectName: projectNames.join(' + '),
    projects: projectNames,
    projectRoot: primaryRoot,
    fusionCliAvailable: cliStatus.available,
    fusionVersion: cliStatus.version,
    nodes,
    modelEdges,
    columnEdges,
    lastScannedAt: new Date().toISOString(),
  };

  graph.slimCiReport = await analyzeSlimCi(graph);
  return graph;
}

function topoSortModels(
  rawModels: Map<string, { name: string; refs: string[] }>
): string[] {
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const result: string[] = [];

  function visit(name: string) {
    if (visited.has(name) || visiting.has(name)) return;
    visiting.add(name);
    const m = rawModels.get(name);
    if (m) {
      for (const dep of m.refs) {
        if (rawModels.has(dep)) {
          visit(dep);
        }
      }
      visiting.delete(name);
      visited.add(name);
      result.push(name);
    }
  }

  for (const name of rawModels.keys()) {
    visit(name);
  }
  return result;
}

function mergeColumnMetadata(
  parsedCols: ColumnNode[],
  yamlCols: ColumnNode[],
  manifestCols?: Record<string, { name?: string; data_type?: string; description?: string }>
): ColumnNode[] {
  const yamlMap = new Map<string, ColumnNode>();
  for (const yc of yamlCols) {
    yamlMap.set(yc.name.toLowerCase(), yc);
  }

  const manifestMap = new Map<
    string,
    { name?: string; data_type?: string; description?: string }
  >();
  if (manifestCols) {
    for (const [k, v] of Object.entries(manifestCols)) {
      manifestMap.set((v.name || k).toLowerCase(), v);
    }
  }

  const merged: ColumnNode[] = parsedCols.map((pc) => {
    const ym = yamlMap.get(pc.name.toLowerCase());
    const mm = manifestMap.get(pc.name.toLowerCase());
    return {
      ...pc,
      dataType: pc.dataType || mm?.data_type || ym?.dataType,
      description: pc.description || ym?.description || mm?.description,
      tests: ym?.tests,
    };
  });

  // Add any documented columns not picked up by static SQL parse
  for (const yc of yamlCols) {
    if (!merged.some((c) => c.name.toLowerCase() === yc.name.toLowerCase())) {
      merged.push(yc);
    }
  }

  return merged;
}
