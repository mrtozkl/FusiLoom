import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { DbtProjectGraph } from './core/types';
import { scanDbtProjects } from './core/dbtProjectScanner';
import { traceColumnLineage } from './core/lineageGraph';
import { detectFusionCli, runFusionCliCommand } from './core/fusionCliBridge';
import { runLocalModelPreview } from './core/dataProfiler';
import {
  WorkflowPanel,
  WorkflowWebviewAction,
} from './webview/workflowPanel';
import { AgentPanel } from './webview/agentPanel';
import { PreviewPanel } from './webview/previewPanel';
import { SetupPanel } from './webview/setupPanel';
import {
  ColumnLineageTreeProvider,
  DbtModelsTreeProvider,
} from './providers/dbtTreeProvider';
import {
  DbtCodeLensProvider,
  DbtLineageHoverProvider,
} from './providers/lineageHoverProvider';
import { registerDbtLanguageModelTools } from './agent/languageModelTools';

let currentGraph: DbtProjectGraph | undefined;

function getConfiguredCliPath(): string {
  const fusiPath = vscode.workspace
    .getConfiguration('fusiloom')
    .get<string>('cliPath', 'dbt');
  if (fusiPath && fusiPath !== 'dbt') {
    return fusiPath;
  }
  const legacyPath = vscode.workspace
    .getConfiguration('dbtFusion')
    .get<string>('cliPath', '');
  return legacyPath || fusiPath || 'dbt';
}

function findProjectRootForModel(
  modelName: string,
  fallbackRoot?: string
): string | undefined {
  const filePath = currentGraph?.nodes[modelName]?.filePath;
  if (filePath) {
    let dir = path.dirname(filePath);
    while (dir && dir !== path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, 'dbt_project.yml'))) {
        return dir;
      }
      dir = path.dirname(dir);
    }
  }
  return fallbackRoot;
}

function formatTerminalCommand(exe: string, args: string): string {
  const needsQuote = exe.includes(' ') || exe.includes('\\') || exe.includes('/');
  if (needsQuote && process.platform === 'win32') {
    return `& "${exe}" ${args}`;
  }
  if (needsQuote) {
    return `"${exe}" ${args}`;
  }
  return `${exe} ${args}`;
}

async function findDbtProjectRoots(): Promise<string[]> {
  const roots = new Set<string>();
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return [];

  for (const folder of folders) {
    if (fs.existsSync(path.join(folder.uri.fsPath, 'dbt_project.yml'))) {
      roots.add(folder.uri.fsPath);
    }
  }

  const found = await vscode.workspace.findFiles(
    '**/dbt_project.yml',
    '**/{node_modules,.venv,venv,site-packages,target,.git}/**',
    10
  );
  for (const uri of found) {
    const normalized = uri.fsPath.replace(/\\/g, '/').toLowerCase();
    if (
      normalized.includes('/.venv/') ||
      normalized.includes('/venv/') ||
      normalized.includes('/site-packages/')
    ) {
      continue;
    }
    roots.add(path.dirname(uri.fsPath));
  }
  return Array.from(roots);
}

async function openCopilotChatWithPrompt(
  context: vscode.ExtensionContext,
  prefill?: { modelName?: string; columnName?: string }
): Promise<void> {
  let query = '';
  if (prefill?.modelName && prefill?.columnName) {
    query = `/dbt-lineage Explain column-level lineage and downstream impact for ${prefill.modelName}.${prefill.columnName}`;
  } else if (prefill?.modelName) {
    query = `Explain dbt model ${prefill.modelName}, its column lineage, and suggest tests.`;
  }

  try {
    await vscode.commands.executeCommand('workbench.action.chat.open', {
      query,
      mode: 'FusiLoom Agent',
      isPartialQuery: true,
    });
  } catch {
    AgentPanel.createOrShow(context.extensionUri, () => currentGraph, prefill);
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const modelsTree = new DbtModelsTreeProvider(() => currentGraph);
  const lineageTree = new ColumnLineageTreeProvider();

  const refreshProject = async () => {
    const roots = await findDbtProjectRoots();
    if (roots.length === 0) {
      currentGraph = undefined;
      modelsTree.refresh();
      return;
    }
    const cliPath = getConfiguredCliPath();
    currentGraph = await scanDbtProjects(roots, cliPath);
    modelsTree.refresh();
    if (WorkflowPanel.currentPanel && currentGraph) {
      WorkflowPanel.currentPanel.updateGraph(currentGraph);
    }
  };

  const handleWebviewAction = async (msg: WorkflowWebviewAction) => {
    if (msg.type === 'openFile') {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(msg.filePath));
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
    } else if (msg.type === 'refresh') {
      await refreshProject();
    } else if (msg.type === 'openAgent') {
      await openCopilotChatWithPrompt(context, {
        modelName: msg.modelName,
        columnName: msg.columnName,
      });
    } else if (msg.type === 'runModel') {
      await vscode.commands.executeCommand('fusiloom.runModel', msg.modelName);
    } else if (msg.type === 'previewModel') {
      await vscode.commands.executeCommand('fusiloom.previewModel', msg.modelName);
    } else if (msg.type === 'generateDocs') {
      await vscode.commands.executeCommand('fusiloom.generateSchemaTests', msg.modelName);
    } else if (msg.type === 'runSlimCi') {
      await vscode.commands.executeCommand('fusiloom.runSlimCi');
    }
  };

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('fusiloom.modelsView', modelsTree),
    vscode.window.registerTreeDataProvider('fusiloom.lineageView', lineageTree)
  );

  await refreshProject();

  if (currentGraph) {
    // Open Workflow & Lineage in the bottom 50% editor group automatically
    void WorkflowPanel.createOrShow(
      context.extensionUri,
      currentGraph,
      handleWebviewAction
    );
  }

  if (
    currentGraph &&
    !currentGraph.fusionCliAvailable &&
    !context.globalState.get<boolean>('fusiloom.hideSetupPrompt')
  ) {
    void vscode.window
      .showWarningMessage(
        'dbt CLI was not found automatically. Static SQL lineage is active, but live preview & dbt run require configuration.',
        'Open Setup & Config',
        "Don't Show Again"
      )
      .then((choice) => {
        if (choice === 'Open Setup & Config') {
          void SetupPanel.createOrShow(currentGraph?.projectRoot, refreshProject);
        } else if (choice === "Don't Show Again") {
          void context.globalState.update('fusiloom.hideSetupPrompt', true);
        }
      });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'fusiloom.openWorkflow',
      async (focus?: { modelName?: string; columnName?: string }) => {
        if (!currentGraph) {
          await refreshProject();
        }
        await WorkflowPanel.createOrShow(
          context.extensionUri,
          currentGraph,
          handleWebviewAction,
          focus
        );
      }
    ),

    vscode.commands.registerCommand('fusiloom.refreshProject', refreshProject),

    vscode.commands.registerCommand(
      'fusiloom.showColumnLineage',
      async (modelNameArg?: string, columnNameArg?: string) => {
        if (!currentGraph) {
          await refreshProject();
        }
        if (!currentGraph) {
          vscode.window.showWarningMessage('No dbt project found in workspace.');
          return;
        }

        let modelName = modelNameArg;
        let columnName = columnNameArg;

        if (!modelName || !columnName) {
          const editor = vscode.window.activeTextEditor;
          if (editor) {
            modelName = path.basename(editor.document.uri.fsPath, '.sql');
            const range = editor.document.getWordRangeAtPosition(
              editor.selection.active,
              /[a-zA-Z_][a-zA-Z0-9_]*/
            );
            if (range) {
              columnName = editor.document.getText(range);
            }
          }
        }

        if (!modelName || !columnName) {
          vscode.window.showInformationMessage(
            'Place cursor on a column name in a dbt SQL model to trace lineage.'
          );
          return;
        }

        const trace = traceColumnLineage(currentGraph, modelName, columnName);
        lineageTree.setTrace(trace);
        await WorkflowPanel.createOrShow(
          context.extensionUri,
          currentGraph,
          handleWebviewAction,
          { modelName, columnName }
        );
      }
    ),

    vscode.commands.registerCommand(
      'fusiloom.openLocalAgent',
      async (prefill?: { modelName?: string; columnName?: string }) => {
        await openCopilotChatWithPrompt(context, prefill);
      }
    ),

    vscode.commands.registerCommand('fusiloom.runCliParse', async () => {
      const roots = await findDbtProjectRoots();
      const root = currentGraph?.projectRoot || roots[0];
      if (!root) {
        vscode.window.showWarningMessage('No dbt_project.yml found.');
        return;
      }
      const cliPath = getConfiguredCliPath();
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Running local dbt parse...',
        },
        async () => {
          const res = await runFusionCliCommand(cliPath, ['parse'], root);
          if (res.success) {
            vscode.window.showInformationMessage('dbt parse completed. Refreshing lineage...');
            await refreshProject();
          } else {
            vscode.window.showErrorMessage(`dbt parse failed: ${res.stderr}`);
          }
        }
      );
    }),

    vscode.commands.registerCommand('fusiloom.runModel', async (modelNameArg?: string) => {
      const modelName =
        modelNameArg ||
        (vscode.window.activeTextEditor
          ? path.basename(vscode.window.activeTextEditor.document.uri.fsPath, '.sql')
          : undefined);
      if (!modelName) return;

      const roots = await findDbtProjectRoots();
      const root = findProjectRootForModel(modelName, currentGraph?.projectRoot || roots[0]);
      const cliPath = getConfiguredCliPath();
      const status = await detectFusionCli(cliPath, root);
      const exe = status.available ? status.executable : cliPath;

      const term = vscode.window.createTerminal({
        name: `dbt: ${modelName}`,
        cwd: root,
      });
      term.show();
      term.sendText(formatTerminalCommand(exe, `run --select ${modelName}`));
    }),

    vscode.commands.registerCommand('fusiloom.previewModel', async (modelNameArg?: string) => {
      const modelName =
        modelNameArg ||
        (vscode.window.activeTextEditor
          ? path.basename(vscode.window.activeTextEditor.document.uri.fsPath, '.sql')
          : undefined);
      if (!modelName) return;

      const roots = await findDbtProjectRoots();
      const root = findProjectRootForModel(modelName, currentGraph?.projectRoot || roots[0]);
      if (!root) {
        vscode.window.showWarningMessage('No dbt_project.yml found.');
        return;
      }

      const cliPath = getConfiguredCliPath();

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Previewing ${modelName} via local dbt show...`,
        },
        async () => {
          const result = await runLocalModelPreview(cliPath, root, modelName, 50);
          PreviewPanel.showResult(result, currentGraph?.nodes[modelName]);
        }
      );
    }),

    vscode.commands.registerCommand('fusiloom.openSetup', async () => {
      const roots = await findDbtProjectRoots();
      await SetupPanel.createOrShow(
        currentGraph?.projectRoot || roots[0],
        refreshProject
      );
    }),

    vscode.commands.registerCommand(
      'fusiloom.generateSchemaTests',
      async (modelArg?: string | { node?: { name?: string } }) => {
        const argName =
          typeof modelArg === 'string'
            ? modelArg
            : modelArg?.node?.name;
        const modelName =
          argName ||
          (vscode.window.activeTextEditor
            ? path.basename(vscode.window.activeTextEditor.document.uri.fsPath, '.sql')
            : undefined);
        const query = modelName
          ? `/dbt-tests Generate schema.yml documentation and dbt tests for ${modelName}`
          : `/dbt-tests Generate schema.yml documentation and dbt tests`;

        try {
          await vscode.commands.executeCommand('workbench.action.chat.open', {
            query,
            mode: 'FusiLoom Agent',
            isPartialQuery: true,
          });
        } catch {
          vscode.window.showInformationMessage(
            'Open Copilot Chat and run /dbt-tests with FusiLoom Agent.'
          );
        }
      }
    ),

    vscode.commands.registerCommand('fusiloom.runSlimCi', async () => {
      if (!currentGraph) {
        await refreshProject();
      }
      const ci = currentGraph?.slimCiReport;
      if (!ci || ci.modifiedModels.length === 0) {
        vscode.window.showInformationMessage('Slim CI: No modified dbt models detected in git.');
        return;
      }
      const modelsToRun = Array.from(
        new Set([...ci.modifiedModels, ...ci.impactedModels])
      );
      const roots = await findDbtProjectRoots();
      const root = findProjectRootForModel(modelsToRun[0], currentGraph?.projectRoot || roots[0]);
      const cliPath = getConfiguredCliPath();
      const status = await detectFusionCli(cliPath, root);
      const exe = status.available ? status.executable : cliPath;

      const term = vscode.window.createTerminal({
        name: 'FusiLoom Slim CI (modified+)',
        cwd: root,
      });
      term.show();
      term.sendText(formatTerminalCommand(exe, `run --select ${modelsToRun.join(' ')}`));
    })
  );

  // Hover & CodeLens for SQL / Jinja-SQL
  const sqlSelector: vscode.DocumentSelector = [
    { language: 'sql', scheme: 'file' },
    { language: 'jinja-sql', scheme: 'file' },
  ];
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      sqlSelector,
      new DbtLineageHoverProvider(() => currentGraph)
    ),
    vscode.languages.registerCodeLensProvider(
      sqlSelector,
      new DbtCodeLensProvider(() => currentGraph)
    )
  );

  // Auto-refresh on SQL/YAML save (debounced for large projects)
  let refreshTimer: NodeJS.Timeout | undefined;
  const scheduleRefresh = () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      void refreshProject();
    }, 400);
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{sql,yml,yaml}');
  watcher.onDidChange(scheduleRefresh);
  watcher.onDidCreate(scheduleRefresh);
  watcher.onDidDelete(scheduleRefresh);
  context.subscriptions.push(watcher);

  // Copilot / Language Model Tools (used by Custom Agent & Prompt Files)
  registerDbtLanguageModelTools(context, () => currentGraph, getConfiguredCliPath);
}

export function deactivate(): void {
  // Cleanup handled by disposables
}
