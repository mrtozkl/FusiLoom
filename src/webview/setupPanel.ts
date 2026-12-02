import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { detectFusionCli } from '../core/fusionCliBridge';

export class SetupPanel {
  public static currentPanel: SetupPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly projectRoot?: string,
    private readonly onSaved?: () => Promise<void>
  ) {
    this.panel = panel;
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      async (msg: {
        type: string;
        cliPath?: string;
        aiProvider?: string;
        localLlmEndpoint?: string;
        localLlmModel?: string;
      }) => {
        const config = vscode.workspace.getConfiguration('fusiloom');

        if (msg.type === 'browseCli') {
          const picked = await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: 'Select dbt / dbtf executable',
            filters:
              process.platform === 'win32'
                ? { Executables: ['exe', 'cmd', 'bat'] }
                : undefined,
          });
          if (picked && picked[0]) {
            await config.update(
              'cliPath',
              picked[0].fsPath,
              vscode.ConfigurationTarget.Global
            );
            await this.refreshState();
          }
        } else if (msg.type === 'saveConfig') {
          if (msg.cliPath !== undefined) {
            await config.update(
              'cliPath',
              msg.cliPath.trim() || 'dbt',
              vscode.ConfigurationTarget.Global
            );
          }
          if (msg.aiProvider !== undefined) {
            await config.update(
              'aiProvider',
              msg.aiProvider,
              vscode.ConfigurationTarget.Global
            );
          }
          if (msg.localLlmEndpoint !== undefined) {
            await config.update(
              'localLlmEndpoint',
              msg.localLlmEndpoint.trim(),
              vscode.ConfigurationTarget.Global
            );
          }
          if (msg.localLlmModel !== undefined) {
            await config.update(
              'localLlmModel',
              msg.localLlmModel.trim(),
              vscode.ConfigurationTarget.Global
            );
          }
          await this.refreshState();
          if (this.onSaved) {
            await this.onSaved();
          }
          vscode.window.showInformationMessage(
            'dbt Fusion Studio settings saved & re-checked.'
          );
        } else if (msg.type === 'openSettings') {
          await vscode.commands.executeCommand(
            'workbench.action.openSettings',
            'fusiloom'
          );
        } else if (msg.type === 'openProfiles') {
          const homeProfiles = path.join(os.homedir(), '.dbt', 'profiles.yml');
          const projProfiles = this.projectRoot
            ? path.join(this.projectRoot, 'profiles.yml')
            : '';
          const target =
            projProfiles && fs.existsSync(projProfiles)
              ? projProfiles
              : homeProfiles;
          if (fs.existsSync(target)) {
            const doc = await vscode.workspace.openTextDocument(
              vscode.Uri.file(target)
            );
            await vscode.window.showTextDocument(doc);
          } else {
            vscode.window.showInformationMessage(
              `profiles.yml not found at ${homeProfiles}. Run 'dbt init' or create it manually.`
            );
          }
        }
      },
      null,
      this.disposables
    );
  }

  public static async createOrShow(
    projectRoot?: string,
    onSaved?: () => Promise<void>
  ): Promise<SetupPanel> {
    if (SetupPanel.currentPanel) {
      SetupPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      await SetupPanel.currentPanel.refreshState();
      return SetupPanel.currentPanel;
    }

    const panel = vscode.window.createWebviewPanel(
      'fusiloomSetup',
      'FusiLoom: Setup & Configuration',
      vscode.ViewColumn.One,
      { enableScripts: true }
    );

    const instance = new SetupPanel(panel, projectRoot, onSaved);
    SetupPanel.currentPanel = instance;
    await instance.refreshState();
    return instance;
  }

  private async refreshState(): Promise<void> {
    const config = vscode.workspace.getConfiguration('fusiloom');
    const cliPath = config.get<string>('cliPath', 'dbt');
    const aiProvider = config.get<string>('aiProvider', 'auto');
    const localLlmEndpoint = config.get<string>(
      'localLlmEndpoint',
      'http://localhost:11434/v1/chat/completions'
    );
    const localLlmModel = config.get<string>('localLlmModel', 'qwen2.5-coder:7b');

    const cliStatus = await detectFusionCli(cliPath, this.projectRoot);
    const homeProfiles = path.join(os.homedir(), '.dbt', 'profiles.yml');
    const projProfiles = this.projectRoot
      ? path.join(this.projectRoot, 'profiles.yml')
      : '';
    const hasProfiles =
      fs.existsSync(homeProfiles) ||
      (Boolean(projProfiles) && fs.existsSync(projProfiles));

    this.panel.webview.html = this.getHtml({
      cliPath,
      cliAvailable: cliStatus.available,
      cliVersion: cliStatus.version,
      cliResolvedExe: cliStatus.executable,
      hasProfiles,
      homeProfiles,
      aiProvider,
      localLlmEndpoint,
      localLlmModel,
    });
  }

  private getHtml(state: {
    cliPath: string;
    cliAvailable: boolean;
    cliVersion?: string;
    cliResolvedExe: string;
    hasProfiles: boolean;
    homeProfiles: string;
    aiProvider: string;
    localLlmEndpoint: string;
    localLlmModel: string;
  }): string {
    const nonce = Math.random().toString(36).slice(2);
    const statusBadge = (ok: boolean, okText: string, failText: string) =>
      ok
        ? `<span class="badge ok">${escapeHtml(okText)}</span>`
        : `<span class="badge warn">${escapeHtml(failText)}</span>`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family, system-ui, sans-serif);
      background: var(--vscode-editor-background, #0f1117);
      color: var(--vscode-editor-foreground, #e4e7ef);
      padding: 24px 32px;
      max-width: 820px;
      margin: 0 auto;
      line-height: 1.5;
    }
    h1 { font-size: 20px; margin-bottom: 6px; }
    .subtitle { color: var(--vscode-descriptionForeground, #8b93a7); font-size: 13px; margin-bottom: 22px; }
    .card {
      background: var(--vscode-sideBar-background, #161922);
      border: 1px solid var(--vscode-panel-border, #2a2f3d);
      border-radius: 10px;
      padding: 16px 18px;
      margin-bottom: 16px;
    }
    .card-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
    .card-title { font-size: 14px; font-weight: 600; }
    .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
    .badge.ok { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.4); }
    .badge.warn { background: rgba(245, 158, 11, 0.18); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.4); }
    .desc { font-size: 12.5px; color: var(--vscode-descriptionForeground, #94a3b8); margin-bottom: 12px; }
    .row { display: flex; gap: 8px; align-items: center; margin-bottom: 10px; }
    label { font-size: 12px; display: block; margin-bottom: 4px; color: #cbd5e1; }
    input, select {
      flex: 1;
      width: 100%;
      background: var(--vscode-input-background, #1e222e);
      color: var(--vscode-editor-foreground, #e4e7ef);
      border: 1px solid var(--vscode-panel-border, #2a2f3d);
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 12.5px;
    }
    .btn {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--vscode-panel-border, #2a2f3d);
      background: var(--vscode-button-secondaryBackground, #232836);
      color: var(--vscode-editor-foreground, #e4e7ef);
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .btn-primary {
      background: var(--vscode-button-background, #0ea5e9);
      color: #fff;
      border-color: transparent;
      font-weight: 600;
    }
    code {
      background: rgba(0,0,0,0.35);
      padding: 2px 5px;
      border-radius: 4px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11.5px;
    }
    .actions { display: flex; gap: 10px; margin-top: 18px; }
  </style>
</head>
<body>
  <h1>FusiLoom — Setup &amp; Configuration</h1>
  <p class="subtitle">Static SQL column-level lineage &amp; Workflow DAG work out of the box. Complete the optional items below to enable live warehouse preview, <code>dbt run</code>, and local LLM agents.</p>

  <div class="card">
    <div class="card-header">
      <span class="card-title">1. dbt / dbt Fusion CLI Executable</span>
      ${statusBadge(state.cliAvailable, `Detected (${state.cliVersion || state.cliResolvedExe})`, 'Not Found')}
    </div>
    <p class="desc">
      Required for <code>dbt show</code> (Data Preview), <code>dbt parse</code>, and <code>dbt run</code>.
      Point this to your <code>dbtf</code> / <code>dbt.exe</code> inside your Python virtualenv (e.g. <code>.venv\\Scripts\\dbt.exe</code>).
    </p>
    <label for="cliPath">fusiloom.cliPath</label>
    <div class="row">
      <input id="cliPath" type="text" value="${escapeHtml(state.cliPath)}" />
      <button id="browseCliBtn" class="btn">Browse...</button>
    </div>
  </div>

  <div class="card">
    <div class="card-header">
      <span class="card-title">2. Warehouse Connection (profiles.yml)</span>
      ${statusBadge(state.hasProfiles, 'profiles.yml Found', 'Not Found')}
    </div>
    <p class="desc">
      dbt reads warehouse credentials from <code>${escapeHtml(state.homeProfiles)}</code> or a project-local <code>profiles.yml</code>.
    </p>
    <button id="openProfilesBtn" class="btn">Open / Check profiles.yml</button>
  </div>

  <div class="card">
    <div class="card-header">
      <span class="card-title">3. AI Agent Configuration (Copilot / Local LLM)</span>
      ${statusBadge(true, `Mode: ${state.aiProvider}`, 'Not Configured')}
    </div>
    <p class="desc">
      Use VS Code's built-in <strong>dbt Fusion Agent</strong> in Copilot Chat, or configure a local OpenAI-compatible server (Ollama / LM Studio).
    </p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
      <div>
        <label for="aiProvider">AI Provider</label>
        <select id="aiProvider">
          <option value="auto" ${state.aiProvider === 'auto' ? 'selected' : ''}>auto (Copilot + Local fallback)</option>
          <option value="copilot" ${state.aiProvider === 'copilot' ? 'selected' : ''}>copilot</option>
          <option value="local-llm" ${state.aiProvider === 'local-llm' ? 'selected' : ''}>local-llm (Ollama / LM Studio)</option>
        </select>
      </div>
      <div>
        <label for="localLlmModel">Local LLM Model</label>
        <input id="localLlmModel" type="text" value="${escapeHtml(state.localLlmModel)}" />
      </div>
    </div>
    <div style="margin-top:10px;">
      <label for="localLlmEndpoint">Local LLM Endpoint</label>
      <input id="localLlmEndpoint" type="text" value="${escapeHtml(state.localLlmEndpoint)}" />
    </div>
  </div>

  <div class="actions">
    <button id="saveBtn" class="btn btn-primary">Save &amp; Test Configuration</button>
    <button id="openSettingsBtn" class="btn">Open VS Code Settings</button>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('browseCliBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'browseCli' });
    });
    document.getElementById('openProfilesBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'openProfiles' });
    });
    document.getElementById('openSettingsBtn').addEventListener('click', () => {
      vscode.postMessage({ type: 'openSettings' });
    });
    document.getElementById('saveBtn').addEventListener('click', () => {
      vscode.postMessage({
        type: 'saveConfig',
        cliPath: document.getElementById('cliPath').value,
        aiProvider: document.getElementById('aiProvider').value,
        localLlmEndpoint: document.getElementById('localLlmEndpoint').value,
        localLlmModel: document.getElementById('localLlmModel').value
      });
    });
  </script>
</body>
</html>`;
  }

  public dispose(): void {
    SetupPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) d.dispose();
    }
  }
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
