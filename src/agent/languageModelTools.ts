import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import * as yaml from 'js-yaml';
import { DbtProjectGraph } from '../core/types';
import { analyzeColumnImpact, traceColumnLineage } from '../core/lineageGraph';
import { runLocalModelPreview } from '../core/dataProfiler';
import {
  generateSchemaYamlDraft,
  mergeModelIntoSchemaYaml,
} from '../core/schemaTestGenerator';

function textResult(data: unknown): vscode.LanguageModelToolResult {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(text)]);
}

function redactSecrets(obj: unknown): unknown {
  if (Array.isArray(obj)) {
    return obj.map(redactSecrets);
  }
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (/password|secret|token|private_key|passphrase/i.test(k)) {
        out[k] = '***REDACTED***';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return obj;
}

export function registerDbtLanguageModelTools(
  context: vscode.ExtensionContext,
  getGraph: () => DbtProjectGraph | undefined,
  getCliPath: () => string = () => 'dbt'
): void {
  if (!vscode.lm || typeof vscode.lm.registerTool !== 'function') {
    return;
  }

  context.subscriptions.push(
    vscode.lm.registerTool<{ filter?: string }>('dbt_get_project_graph', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded in workspace.');

        const filter = options.input.filter?.toLowerCase();
        const nodes = Object.values(graph.nodes)
          .filter((n) => !filter || n.name.toLowerCase().includes(filter))
          .slice(0, 200)
          .map((n) => ({
            name: n.name,
            type: n.type,
            layer: n.layer,
            projectName: n.projectName,
            materialization: n.materialization,
            refs: n.refs,
            sources: n.sources.map((s) => s.id),
            columns: n.columns.map((c) => c.name),
          }));

        return textResult({
          projectName: graph.projectName,
          totalAssets: Object.keys(graph.nodes).length,
          fusionCliAvailable: graph.fusionCliAvailable,
          nodes,
          modelEdgesCount: graph.modelEdges.length,
        });
      },
    }),

    vscode.lm.registerTool<{ modelName: string; columnName: string }>(
      'dbt_get_column_lineage',
      {
        async invoke(options) {
          const graph = getGraph();
          if (!graph) return textResult('No dbt project loaded.');
          return textResult(
            traceColumnLineage(graph, options.input.modelName, options.input.columnName)
          );
        },
      }
    ),

    vscode.lm.registerTool<{ modelName: string; columnName: string }>(
      'dbt_impact_analysis',
      {
        async invoke(options) {
          const graph = getGraph();
          if (!graph) return textResult('No dbt project loaded.');
          return textResult(
            analyzeColumnImpact(graph, options.input.modelName, options.input.columnName)
          );
        },
      }
    ),

    vscode.lm.registerTool<{ modelName: string }>('dbt_read_model', {
      async invoke(options) {
        const graph = getGraph();
        const node = graph?.nodes[options.input.modelName];
        if (!node) return textResult(`Model '${options.input.modelName}' not found.`);
        return textResult({
          name: node.name,
          layer: node.layer,
          projectName: node.projectName,
          materialization: node.materialization,
          filePath: node.filePath,
          description: node.description,
          columns: node.columns,
          sql: node.sql,
        });
      },
    }),

    vscode.lm.registerTool<Record<string, never>>('dbt_slim_ci_diff', {
      async invoke() {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');
        return textResult(
          graph.slimCiReport || {
            gitAvailable: false,
            modifiedModels: [],
            impactedModels: [],
            breakingChanges: [],
          }
        );
      },
    }),

    vscode.lm.registerTool<{ query?: string; layer?: string }>('dbt_search_catalog', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const q = (options.input.query || '').trim().toLowerCase();
        const layer = options.input.layer || 'all';

        const matches = Object.values(graph.nodes)
          .filter((n) => {
            if (layer !== 'all' && n.layer !== layer) return false;
            if (!q) return true;
            return (
              n.name.toLowerCase().includes(q) ||
              (n.description || '').toLowerCase().includes(q) ||
              n.columns.some((c) => c.name.toLowerCase().includes(q))
            );
          })
          .slice(0, 100)
          .map((n) => ({
            name: n.name,
            type: n.type,
            layer: n.layer,
            projectName: n.projectName,
            materialization: n.materialization,
            description: n.description,
            columnsCount: n.columns.length,
            crossProjectRefs: n.crossProjectRefs,
          }));

        return textResult({ totalMatches: matches.length, results: matches });
      },
    }),

    vscode.lm.registerTool<{ sourceName?: string }>('dbt_get_sources', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const filter = options.input.sourceName?.toLowerCase();
        const sources = Object.values(graph.nodes)
          .filter((n) => n.type === 'source')
          .filter((n) => !filter || n.name.toLowerCase().includes(filter))
          .map((src) => {
            const consumers = graph.modelEdges
              .filter((e) => e.from === src.id)
              .map((e) => e.to);
            return {
              id: src.id,
              schema: src.schema,
              database: src.database,
              description: src.description,
              columns: src.columns.map((c) => ({
                name: c.name,
                dataType: c.dataType,
                description: c.description,
              })),
              downstreamConsumers: consumers,
            };
          });

        return textResult({ totalSources: sources.length, sources });
      },
    }),

    vscode.lm.registerTool<Record<string, never>>('dbt_audit_coverage', {
      async invoke() {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const models = Object.values(graph.nodes).filter((n) => n.type === 'model');
        const hasDownstream = new Set(graph.modelEdges.map((e) => e.from));

        const modelsMissingDesc = models
          .filter((m) => !m.description)
          .map((m) => m.name);

        const undocumentedColumns: { model: string; columns: string[] }[] = [];
        let totalCols = 0;
        let documentedCols = 0;

        for (const m of models) {
          const missing = m.columns.filter((c) => !c.description).map((c) => c.name);
          totalCols += m.columns.length;
          documentedCols += m.columns.length - missing.length;
          if (missing.length > 0) {
            undocumentedColumns.push({ model: m.name, columns: missing });
          }
        }

        const orphanNonMartModels = models
          .filter((m) => m.layer !== 'mart' && !hasDownstream.has(m.id))
          .map((m) => m.name);

        return textResult({
          totalModels: models.length,
          modelsWithDescription: models.length - modelsMissingDesc.length,
          modelDocCoveragePct:
            models.length > 0
              ? Math.round(((models.length - modelsMissingDesc.length) / models.length) * 100)
              : 100,
          totalColumns: totalCols,
          columnDocCoveragePct:
            totalCols > 0 ? Math.round((documentedCols / totalCols) * 100) : 100,
          modelsMissingDescription: modelsMissingDesc.slice(0, 50),
          undocumentedColumns: undocumentedColumns.slice(0, 30),
          orphanNonMartModels: orphanNonMartModels.slice(0, 30),
        });
      },
    }),

    vscode.lm.registerTool<{ modelName: string }>('dbt_get_model_neighbors', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const target = options.input.modelName;
        const node = graph.nodes[target];
        if (!node) return textResult(`Model or source '${target}' not found.`);

        const upstreamDirect = graph.modelEdges
          .filter((e) => e.to === target)
          .map((e) => e.from);
        const downstreamDirect = graph.modelEdges
          .filter((e) => e.from === target)
          .map((e) => e.to);

        return textResult({
          asset: target,
          layer: node.layer,
          upstreamDirect,
          downstreamDirect,
          crossProjectRefs: node.crossProjectRefs || [],
        });
      },
    }),

    vscode.lm.registerTool<{ modelName: string; limit?: number }>(
      'dbt_preview_model',
      {
        async invoke(options) {
          const graph = getGraph();
          if (!graph) return textResult('No dbt project loaded.');

          const modelName = options.input.modelName;
          const limit = options.input.limit || 20;
          const node = graph.nodes[modelName];
          const root = node?.filePath
            ? findNearestProjectRoot(node.filePath, graph.projectRoot)
            : graph.projectRoot;

          const res = await runLocalModelPreview(getCliPath(), root, modelName, limit);
          if (!res.success) {
            return textResult({
              modelName,
              livePreviewAvailable: false,
              reason: res.errorMessage,
              staticColumns: node?.columns || [],
            });
          }
          return textResult({
            modelName,
            livePreviewAvailable: true,
            rowCount: res.rows.length,
            profiles: res.profiles,
            rows: res.rows,
          });
        },
      }
    ),

    vscode.lm.registerTool<Record<string, never>>('dbt_read_project_config', {
      async invoke() {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const projYmlPath = path.join(graph.projectRoot, 'dbt_project.yml');
        let projectConfig: unknown = null;
        if (fs.existsSync(projYmlPath)) {
          try {
            projectConfig = yaml.load(fs.readFileSync(projYmlPath, 'utf8'));
          } catch {
            projectConfig = 'Failed to parse dbt_project.yml';
          }
        }

        const profileName =
          projectConfig &&
          typeof projectConfig === 'object' &&
          typeof (projectConfig as { profile?: unknown }).profile === 'string'
            ? (projectConfig as { profile: string }).profile
            : undefined;

        const profilesPath = fs.existsSync(path.join(graph.projectRoot, 'profiles.yml'))
          ? path.join(graph.projectRoot, 'profiles.yml')
          : path.join(os.homedir(), '.dbt', 'profiles.yml');

        let activeProfile: unknown = 'Not found';
        if (fs.existsSync(profilesPath)) {
          try {
            const allProfiles = yaml.load(fs.readFileSync(profilesPath, 'utf8')) as Record<
              string,
              unknown
            >;
            if (profileName && allProfiles && allProfiles[profileName]) {
              activeProfile = redactSecrets(allProfiles[profileName]);
            } else {
              activeProfile = redactSecrets(allProfiles);
            }
          } catch {
            activeProfile = 'Failed to parse profiles.yml';
          }
        }

        return textResult({
          projectRoot: graph.projectRoot,
          fusionCliAvailable: graph.fusionCliAvailable,
          fusionVersion: graph.fusionVersion,
          dbtProjectYml: projectConfig,
          profilesYmlPath: fs.existsSync(profilesPath) ? profilesPath : null,
          activeProfile,
        });
      },
    }),

    vscode.lm.registerTool<{ assetName: string }>('dbt_get_schema_yaml', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const asset = options.input.assetName.toLowerCase();
        const node = graph.nodes[options.input.assetName];
        const ymlFiles = collectYamlFiles(graph.projectRoot);
        const matches: { file: string; entry: unknown }[] = [];

        for (const yf of ymlFiles) {
          try {
            const doc = yaml.load(fs.readFileSync(yf, 'utf8')) as {
              models?: Array<{ name?: string }>;
              sources?: Array<{ name?: string; tables?: Array<{ name?: string }> }>;
            };
            if (!doc) continue;

            for (const m of doc.models || []) {
              if (m.name?.toLowerCase() === asset) {
                matches.push({ file: yf, entry: m });
              }
            }
            for (const s of doc.sources || []) {
              for (const t of s.tables || []) {
                const full = `${s.name}.${t.name}`.toLowerCase();
                if (t.name?.toLowerCase() === asset || full === asset) {
                  matches.push({ file: yf, entry: { source: s.name, table: t } });
                }
              }
            }
          } catch {
            // Ignore malformed YAML
          }
        }

        return textResult({
          assetName: options.input.assetName,
          knownFile: node?.filePath,
          yamlMatches: matches,
        });
      },
    }),

    vscode.lm.registerTool<{ modelName: string }>('dbt_draft_schema_tests', {
      async invoke(options) {
        const graph = getGraph();
        if (!graph) return textResult('No dbt project loaded.');

        const draft = generateSchemaYamlDraft(graph, options.input.modelName);
        if (!draft) {
          return textResult(`Model '${options.input.modelName}' not found.`);
        }
        return textResult({
          ...draft,
          schemaFileExists: fs.existsSync(draft.targetSchemaPath),
        });
      },
    }),

    vscode.lm.registerTool<{ modelName: string; modelYaml: string }>(
      'dbt_apply_schema_yaml',
      {
        prepareInvocation(options) {
          return {
            invocationMessage: `Updating schema.yml for ${options.input.modelName}`,
            confirmationMessages: {
              title: 'Update dbt schema.yml',
              message: new vscode.MarkdownString(
                `Merge generated documentation & tests for **\`${options.input.modelName}\`** into \`schema.yml\`?`
              ),
            },
          };
        },
        async invoke(options) {
          const graph = getGraph();
          if (!graph) return textResult('No dbt project loaded.');

          const node = graph.nodes[options.input.modelName];
          if (!node || node.type !== 'model') {
            return textResult(`Model '${options.input.modelName}' not found.`);
          }

          const targetDir = node.filePath
            ? path.dirname(node.filePath)
            : path.join(graph.projectRoot, 'models');
          const schemaPath = path.join(targetDir, 'schema.yml');
          const existing = fs.existsSync(schemaPath)
            ? fs.readFileSync(schemaPath, 'utf8')
            : undefined;

          const merged = mergeModelIntoSchemaYaml(existing, options.input.modelYaml);
          const uri = vscode.Uri.file(schemaPath);
          const edit = new vscode.WorkspaceEdit();

          if (fs.existsSync(schemaPath)) {
            const doc = await vscode.workspace.openTextDocument(uri);
            const fullRange = new vscode.Range(
              doc.positionAt(0),
              doc.positionAt(doc.getText().length)
            );
            edit.replace(uri, fullRange, merged);
          } else {
            edit.createFile(uri, { ignoreIfExists: true });
            edit.insert(uri, new vscode.Position(0, 0), merged);
          }

          const applied = await vscode.workspace.applyEdit(edit);
          if (!applied) {
            return textResult(`Failed to apply WorkspaceEdit to ${schemaPath}`);
          }
          const savedDoc = await vscode.workspace.openTextDocument(uri);
          await savedDoc.save();
          await vscode.window.showTextDocument(savedDoc, vscode.ViewColumn.One);

          return textResult({
            status: 'applied',
            schemaPath,
            modelName: options.input.modelName,
          });
        },
      }
    )
  );
}

function findNearestProjectRoot(filePath: string, fallback: string): string {
  let dir = path.dirname(filePath);
  while (dir && dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'dbt_project.yml'))) return dir;
    dir = path.dirname(dir);
  }
  return fallback;
}

function collectYamlFiles(root: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(root)) return results;

  const stack = [root];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === '.venv' ||
        entry.name === 'venv' ||
        entry.name === 'target' ||
        entry.name === '.git'
      ) {
        continue;
      }
      const full = path.join(curr, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name.endsWith('.yml') || entry.name.endsWith('.yaml')) {
        results.push(full);
      }
    }
  }
  return results;
}
