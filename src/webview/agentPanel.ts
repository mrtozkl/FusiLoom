import * as vscode from 'vscode';
import { DbtProjectGraph } from '../core/types';
import { buildDbtAgentContext } from '../agent/contextBuilder';
import { LocalChatMessage, queryLocalLlm } from '../agent/localLlmClient';
import { analyzeColumnImpact, traceColumnLineage } from '../core/lineageGraph';

export class AgentPanel {
  public static currentPanel: AgentPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private history: LocalChatMessage[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly getGraph: () => DbtProjectGraph | undefined
  ) {
    this.panel = panel;
    this.panel.webview.html = this.getHtml();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      async (msg: { type: string; text?: string; code?: string; modelName?: string }) => {
        if (msg.type === 'ask' && msg.text) {
          await this.handleUserPrompt(msg.text);
        } else if (msg.type === 'insertCode' && msg.code) {
          const editor = vscode.window.activeTextEditor;
          if (editor) {
            await editor.edit((eb) => {
              eb.insert(editor.selection.active, msg.code!);
            });
          } else {
            const doc = await vscode.workspace.openTextDocument({
              content: msg.code,
              language: 'sql',
            });
            await vscode.window.showTextDocument(doc);
          }
        } else if (msg.type === 'clear') {
          this.history = [];
        }
      },
      null,
      this.disposables
    );
  }

  public static createOrShow(
    extensionUri: vscode.Uri,
    getGraph: () => DbtProjectGraph | undefined,
    prefill?: { modelName?: string; columnName?: string }
  ): AgentPanel {
    if (AgentPanel.currentPanel) {
      AgentPanel.currentPanel.panel.reveal(vscode.ViewColumn.Beside);
      if (prefill?.modelName) {
        AgentPanel.currentPanel.prefill(prefill);
      }
      return AgentPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      'fusiloomAgent',
      'dbt Fusion AI Agent',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
      }
    );

    const instance = new AgentPanel(panel, extensionUri, getGraph);
    AgentPanel.currentPanel = instance;
    if (prefill?.modelName) {
      instance.prefill(prefill);
    }
    return instance;
  }

  private prefill(prefill: { modelName?: string; columnName?: string }) {
    const prompt = prefill.columnName
      ? `Explain the column-level lineage and downstream impact of ${prefill.modelName}.${prefill.columnName}`
      : `Explain the dbt model ${prefill.modelName} and suggest improvements or tests.`;
    this.panel.webview.postMessage({ type: 'prefill', text: prompt });
  }

  private async handleUserPrompt(text: string): Promise<void> {
    const graph = this.getGraph();
    const activeFile = vscode.window.activeTextEditor?.document.uri.fsPath;
    const contextStr = buildDbtAgentContext(graph, text, activeFile);

    const systemMsg: LocalChatMessage = {
      role: 'system',
      content:
        `You are dbt Fusion Studio AI Agent. You help engineers build, refactor, and trace column-level lineage in dbt V2 Fusion projects. ` +
        `Always use {{ ref('...') }} and {{ source('...', '...') }} in SQL.\n\n=== WORKSPACE CONTEXT ===\n${contextStr}`,
    };

    this.history.push({ role: 'user', content: text });
    const config = vscode.workspace.getConfiguration('fusiloom');
    const provider = config.get<string>('aiProvider', 'auto');

    try {
      let reply = '';

      if (provider !== 'local-llm' && vscode.lm?.selectChatModels) {
        let models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
        if (models.length === 0) {
          models = await vscode.lm.selectChatModels({});
        }
        if (models.length > 0) {
          const lmMessages = [
            vscode.LanguageModelChatMessage.User(systemMsg.content),
            ...this.history.map((m) =>
              m.role === 'user'
                ? vscode.LanguageModelChatMessage.User(m.content)
                : vscode.LanguageModelChatMessage.Assistant(m.content)
            ),
          ];
          const resp = await models[0].sendRequest(
            lmMessages,
            {},
            new vscode.CancellationTokenSource().token
          );
          for await (const chunk of resp.text) {
            reply += chunk;
          }
        }
      }

      if (!reply) {
        const endpoint = config.get<string>(
          'localLlmEndpoint',
          'http://localhost:11434/v1/chat/completions'
        );
        const model = config.get<string>('localLlmModel', 'qwen2.5-coder:7b');
        try {
          reply = await queryLocalLlm(endpoint, model, [systemMsg, ...this.history]);
        } catch (llmErr: unknown) {
          const llmMsg = llmErr instanceof Error ? llmErr.message : String(llmErr);
          const localFallback = buildDeterministicFallback(graph, text);
          reply =
            `${localFallback}\n\n` +
            `---\n` +
            `Note: Generative LLM is currently unavailable (${llmMsg}).\n` +
            `To enable full AI code generation:\n` +
            `• Sign in to GitHub Copilot in VS Code, OR\n` +
            `• Start Ollama locally (\`ollama run ${model}\`) at \`${endpoint}\`.`;
        }
      }

      this.history.push({ role: 'assistant', content: reply });
      this.panel.webview.postMessage({ type: 'reply', text: reply });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.panel.webview.postMessage({
        type: 'error',
        text: `Agent error: ${msg}`,
      });
    }
  }

  public dispose(): void {
    AgentPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) d.dispose();
    }
  }

  private getHtml(): string {
    const scriptUri = this.panel.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'agent-webview.js')
    );
    const nonce = Math.random().toString(36).slice(2);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>dbt Fusion AI Agent</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family, system-ui, sans-serif);
      background: var(--vscode-editor-background, #0f1117);
      color: var(--vscode-editor-foreground, #e4e7ef);
      height: 100vh;
      display: flex;
      flex-direction: column;
    }
    .header {
      padding: 10px 14px;
      border-bottom: 1px solid var(--vscode-panel-border, #2a2f3d);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      font-weight: 600;
    }
    .messages {
      flex: 1;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .msg {
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 12.5px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg.user {
      background: rgba(56, 189, 248, 0.14);
      border: 1px solid rgba(56, 189, 248, 0.3);
      align-self: flex-end;
      max-width: 85%;
    }
    .msg.assistant {
      background: var(--vscode-sideBar-background, #161922);
      border: 1px solid var(--vscode-panel-border, #2a2f3d);
      align-self: flex-start;
      max-width: 95%;
    }
    .msg.error {
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.4);
      color: #fca5a5;
    }
    pre {
      background: rgba(0, 0, 0, 0.35);
      padding: 8px;
      border-radius: 6px;
      overflow-x: auto;
      margin: 6px 0;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
    }
    .insert-btn {
      margin-top: 4px;
      font-size: 11px;
      padding: 3px 8px;
      border-radius: 4px;
      border: 1px solid var(--vscode-panel-border, #2a2f3d);
      background: var(--vscode-button-secondaryBackground, #232836);
      color: var(--vscode-editor-foreground, #e4e7ef);
      cursor: pointer;
    }
    .composer {
      padding: 10px 14px;
      border-top: 1px solid var(--vscode-panel-border, #2a2f3d);
      display: flex;
      gap: 8px;
    }
    textarea {
      flex: 1;
      background: var(--vscode-input-background, #1e222e);
      color: var(--vscode-editor-foreground, #e4e7ef);
      border: 1px solid var(--vscode-panel-border, #2a2f3d);
      border-radius: 6px;
      padding: 8px;
      font-family: inherit;
      font-size: 12px;
      resize: none;
      height: 56px;
    }
    button.send {
      padding: 0 16px;
      border-radius: 6px;
      border: none;
      background: var(--vscode-button-background, #0ea5e9);
      color: #fff;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="header">
    <span>dbt Fusion AI Agent (Copilot / Local LLM)</span>
    <button id="clearBtn" class="insert-btn">Clear</button>
  </div>
  <div id="messages" class="messages">
    <div class="msg assistant">Ask me about column-level lineage, downstream impact, or generating/refactoring dbt models!</div>
  </div>
  <div class="composer">
    <textarea id="promptInput" placeholder="e.g. Trace lineage for fct_orders.total_amount or generate a staging model..."></textarea>
    <button id="sendBtn" class="send">Send</button>
  </div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function buildDeterministicFallback(
  graph: DbtProjectGraph | undefined,
  promptText: string
): string {
  if (!graph) {
    return 'No dbt project is currently loaded in the workspace.';
  }

  // Look for <model>.<column> pattern first
  const dotMatch = promptText.match(/\b([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)\b/);
  if (dotMatch) {
    const modelName = Object.keys(graph.nodes).find(
      (k) => k.toLowerCase() === dotMatch[1].toLowerCase()
    );
    if (modelName) {
      const colName = dotMatch[2];
      const trace = traceColumnLineage(graph, modelName, colName);
      const impact = analyzeColumnImpact(graph, modelName, colName);
      const lines = [
        `[Local Static Engine] Column Lineage for ${modelName}.${colName}:`,
        ``,
        `Upstream Sources (${trace.upstreamEdges.length}):`,
        ...(trace.upstreamEdges.length > 0
          ? trace.upstreamEdges.map(
              (e) => `• ${e.fromModel}.${e.fromColumn} → ${e.toModel}.${e.toColumn} (${e.transformation})`
            )
          : ['• None (originates in this model/source)']),
        ``,
        `Downstream Impact (${impact.impactedModelsCount} models, ${impact.impactedColumnsCount} columns):`,
        ...(impact.impactedColumns.length > 0
          ? impact.impactedColumns.map(
              (c) => `• ${c.model}.${c.column} [${c.layer}] (${c.transformation})`
            )
          : ['• No downstream consumers']),
      ];
      return lines.join('\n');
    }
  }

  // Look for any mentioned model name
  const lowerPrompt = promptText.toLowerCase();
  const matchedModel = Object.values(graph.nodes).find((n) =>
    lowerPrompt.includes(n.name.toLowerCase())
  );
  if (matchedModel) {
    const cols = matchedModel.columns
      .map((c) => `• ${c.name} (${c.transformation}${c.expression ? `: ${c.expression}` : ''})`)
      .join('\n');
    return (
      `[Local Static Engine] Model: ${matchedModel.name} [${matchedModel.layer}]\n` +
      `Materialization: ${matchedModel.materialization || matchedModel.type}\n` +
      `Refs: ${matchedModel.refs.join(', ') || 'none'}\n` +
      `Sources: ${matchedModel.sources.map((s) => s.id).join(', ') || 'none'}\n\n` +
      `Columns (${matchedModel.columns.length}):\n${cols}`
    );
  }

  return `[Local Static Engine] Project '${graph.projectName}' has ${Object.keys(graph.nodes).length} models/sources and ${graph.columnEdges.length} column lineage edges. Mention a model or model.column (e.g. fct_orders.customer_email) for a static trace.`;
}
