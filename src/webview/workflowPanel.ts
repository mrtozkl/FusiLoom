import * as vscode from 'vscode';
import * as path from 'path';
import { DbtProjectGraph } from '../core/types';
import { traceColumnLineage } from '../core/lineageGraph';

export class WorkflowPanel {
  public static currentPanel: WorkflowPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private graph: DbtProjectGraph | undefined;
  private disposables: vscode.Disposable[] = [];

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    private readonly onAction: (msg: WorkflowWebviewAction) => void
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.panel.webview.html = this.getHtml();

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: WorkflowWebviewAction) => {
        if (message.type === 'traceColumn' && this.graph) {
          const trace = traceColumnLineage(
            this.graph,
            message.modelName,
            message.columnName
          );
          this.panel.webview.postMessage({ type: 'columnTrace', trace });
        } else {
          this.onAction(message);
        }
      },
      null,
      this.disposables
    );
  }

  public static async createOrShow(
    extensionUri: vscode.Uri,
    graph: DbtProjectGraph | undefined,
    onAction: (msg: WorkflowWebviewAction) => void,
    focus?: { modelName?: string; columnName?: string }
  ): Promise<WorkflowPanel> {
    if (WorkflowPanel.currentPanel) {
      WorkflowPanel.currentPanel.panel.reveal(vscode.ViewColumn.Two, true);
      if (graph) {
        WorkflowPanel.currentPanel.updateGraph(graph, focus);
      }
      return WorkflowPanel.currentPanel;
    }

    if (vscode.window.tabGroups.all.length < 2) {
      await vscode.commands.executeCommand('workbench.action.editorLayoutTwoRows');
    }

    const panel = vscode.window.createWebviewPanel(
      'fusiloomWorkflow',
      'FusiLoom: Workflow & Lineage',
      { viewColumn: vscode.ViewColumn.Two, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')],
      }
    );

    const instance = new WorkflowPanel(panel, extensionUri, onAction);
    WorkflowPanel.currentPanel = instance;
    if (graph) {
      instance.updateGraph(graph, focus);
    }
    return instance;
  }

  public updateGraph(
    graph: DbtProjectGraph,
    focus?: { modelName?: string; columnName?: string }
  ): void {
    this.graph = graph;
    let trace = undefined;
    if (focus?.modelName && focus?.columnName) {
      trace = traceColumnLineage(graph, focus.modelName, focus.columnName);
    }
    this.panel.webview.postMessage({
      type: 'graphData',
      graph,
      focus,
      trace,
    });
  }

  public dispose(): void {
    WorkflowPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length) {
      const d = this.disposables.pop();
      if (d) d.dispose();
    }
  }

  private getHtml(): string {
    return getWorkflowHtml(this.panel.webview, this.extensionUri);
  }
}

function getWorkflowHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri
): string {
  const scriptUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'dist', 'webview.js')
  );
  const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>dbt Fusion Workflow &amp; Lineage</title>
  <style>
    :root {
      --bg: var(--vscode-editor-background, #0f1117);
      --panel: var(--vscode-sideBar-background, #161922);
      --border: var(--vscode-panel-border, #2a2f3d);
      --text: var(--vscode-editor-foreground, #e4e7ef);
      --muted: var(--vscode-descriptionForeground, #8b93a7);
      --accent: #38bdf8;
      --upstream: #22d3ee;
      --downstream: #f59e0b;
      --src-color: #10b981;
      --stg-color: #3b82f6;
      --int-color: #a855f7;
      --mart-color: #f59e0b;
      --other-color: #64748b;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family, system-ui, -apple-system, sans-serif);
      background: var(--bg);
      color: var(--text);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .toolbar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 14px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
      z-index: 10;
    }
    .brand {
      font-weight: 700;
      font-size: 13px;
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--text);
    }
    .badge {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(56, 189, 248, 0.14);
      color: var(--accent);
      border: 1px solid rgba(56, 189, 248, 0.3);
    }
    .search {
      background: var(--vscode-input-background, #1e222e);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      width: 200px;
      outline: none;
    }
    .search:focus { border-color: var(--accent); }
    .filters { display: flex; gap: 4px; }
    .pill {
      font-size: 11px;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--muted);
      cursor: pointer;
    }
    .pill.active {
      background: var(--accent);
      color: #0b0e14;
      border-color: var(--accent);
      font-weight: 600;
    }
    .spacer { flex: 1; }
    .btn {
      font-size: 11px;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--vscode-button-secondaryBackground, #232836);
      color: var(--text);
      cursor: pointer;
    }
    .btn:hover { border-color: var(--accent); }
    .btn-primary {
      background: var(--vscode-button-background, #0ea5e9);
      color: #fff;
      border-color: transparent;
    }
    .slim-badge {
      font-size: 9px;
      padding: 1px 5px;
      border-radius: 4px;
      font-weight: 700;
      text-transform: uppercase;
    }
    .slim-modified { background: rgba(239, 68, 68, 0.2); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.45); }
    .slim-impacted { background: rgba(245, 158, 11, 0.2); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.45); }
    .mesh-badge {
      font-size: 9px;
      padding: 1px 5px;
      border-radius: 4px;
      background: rgba(168, 85, 247, 0.2);
      color: #d8b4fe;
    }
    .subview {
      flex: 1;
      overflow-y: auto;
      padding: 18px 22px;
      display: none;
    }
    .subview.active { display: block; }
    .catalog-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }
    .catalog-table th, .catalog-table td {
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
      text-align: left;
    }
    .catalog-table th {
      background: rgba(255,255,255,0.03);
      font-size: 11px;
      text-transform: uppercase;
      color: var(--muted);
    }
    .catalog-table tr:hover td { background: rgba(255,255,255,0.03); }
    .ci-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .ci-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
    }
    .ci-card h3 { font-size: 13px; margin-bottom: 8px; }
    .ci-item {
      padding: 6px 8px;
      border-radius: 6px;
      background: rgba(255,255,255,0.04);
      margin-bottom: 6px;
      font-size: 12px;
    }
    .workspace {
      flex: 1;
      display: flex;
      position: relative;
      overflow: hidden;
    }
    .canvas-wrap {
      flex: 1;
      position: relative;
      overflow: hidden;
      cursor: grab;
      background-image: radial-gradient(rgba(255,255,255,0.06) 1px, transparent 1px);
      background-size: 22px 22px;
    }
    .canvas-wrap.grabbing { cursor: grabbing; }
    .stage {
      position: absolute;
      top: 0;
      left: 0;
      transform-origin: 0 0;
    }
    svg.edges {
      position: absolute;
      top: 0;
      left: 0;
      pointer-events: none;
      overflow: visible;
    }
    .node {
      position: absolute;
      width: 245px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      transition: opacity 0.18s, border-color 0.18s;
      user-select: none;
    }
    .node.dimmed { opacity: 0.25; }
    .node.selected { border-color: var(--accent); box-shadow: 0 0 0 2px rgba(56,189,248,0.28); }
    .node-header {
      padding: 8px 10px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: move;
      border-top-left-radius: 9px;
      border-top-right-radius: 9px;
    }
    .node-title-wrap { display: flex; align-items: center; gap: 6px; overflow: hidden; }
    .layer-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .layer-source { background: var(--src-color); }
    .layer-staging { background: var(--stg-color); }
    .layer-intermediate { background: var(--int-color); }
    .layer-mart { background: var(--mart-color); }
    .layer-other { background: var(--other-color); }
    .node-name {
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .node-actions { display: flex; gap: 4px; }
    .icon-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      cursor: pointer;
      font-size: 11px;
      padding: 2px 4px;
      border-radius: 4px;
    }
    .icon-btn:hover { background: rgba(255,255,255,0.08); color: var(--text); }
    .node-meta {
      padding: 4px 10px;
      font-size: 10px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      border-bottom: 1px solid rgba(255,255,255,0.04);
    }
    .col-list {
      max-height: 190px;
      overflow-y: auto;
      padding: 4px 0;
    }
    .col-row {
      padding: 4px 10px;
      font-size: 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      gap: 6px;
    }
    .col-row:hover { background: rgba(255,255,255,0.06); }
    .col-row.col-target { background: rgba(56, 189, 248, 0.22); color: #fff; font-weight: 600; }
    .col-row.col-upstream { background: rgba(34, 211, 238, 0.14); color: var(--upstream); }
    .col-row.col-downstream { background: rgba(245, 158, 11, 0.14); color: var(--downstream); }
    .col-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .col-tag {
      font-size: 9px;
      padding: 1px 5px;
      border-radius: 4px;
      background: rgba(255,255,255,0.07);
      color: var(--muted);
      flex-shrink: 0;
    }
    .inspector {
      width: 310px;
      background: var(--panel);
      border-left: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .inspector.hidden { display: none; }
    .inspector-header {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 12px;
      font-weight: 600;
    }
    .inspector-body {
      padding: 12px 14px;
      overflow-y: auto;
      flex: 1;
      font-size: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .section-title {
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .trace-item {
      padding: 6px 8px;
      border-radius: 6px;
      background: rgba(255,255,255,0.04);
      border: 1px solid var(--border);
      margin-bottom: 5px;
      cursor: pointer;
    }
    .trace-item:hover { border-color: var(--accent); }
    .code-expr {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      background: rgba(0,0,0,0.28);
      padding: 6px 8px;
      border-radius: 6px;
      word-break: break-word;
      color: #a5f3fc;
    }
    .empty-state {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--muted);
      font-size: 13px;
      pointer-events: none;
    }
    .perf-banner {
      position: absolute;
      bottom: 12px;
      left: 12px;
      background: rgba(15, 17, 23, 0.9);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 11px;
      color: var(--muted);
      display: flex;
      align-items: center;
      gap: 8px;
      z-index: 20;
    }
    .perf-banner.hidden { display: none; }
  </style>
</head>
<body>
  <div class="toolbar">
    <div class="brand">
      <span>FusiLoom</span>
      <span id="cliBadge" class="badge">Local Engine</span>
    </div>
    <div class="filters" id="viewTabs">
      <button class="pill active" data-view="dag">DAG</button>
      <button class="pill" data-view="catalog">Data Catalog</button>
      <button class="pill" data-view="slimci" id="slimCiTab">Slim CI</button>
    </div>
    <input id="searchInput" class="search" type="text" placeholder="Filter models or columns..." />
    <div class="filters" id="layerFilters">
      <button class="pill active" data-layer="all">All</button>
      <button class="pill" data-layer="source">Source</button>
      <button class="pill" data-layer="staging">Staging</button>
      <button class="pill" data-layer="intermediate">Intermediate</button>
      <button class="pill" data-layer="mart">Mart</button>
    </div>
    <div class="spacer"></div>
    <button id="clearTraceBtn" class="btn">Clear Trace</button>
    <button id="fitBtn" class="btn">Fit View</button>
    <button id="refreshBtn" class="btn">Refresh</button>
    <button id="agentBtn" class="btn btn-primary">Ask Copilot (dbt)</button>
  </div>

  <div class="workspace">
    <div id="canvasWrap" class="canvas-wrap">
      <div id="stage" class="stage">
        <svg id="edgesSvg" class="edges" width="4000" height="4000"></svg>
        <div id="nodesLayer"></div>
      </div>
      <div id="emptyState" class="empty-state">Scanning dbt project...</div>
      <div id="perfBanner" class="perf-banner hidden"></div>
    </div>

    <div id="catalogView" class="subview"></div>
    <div id="slimCiView" class="subview"></div>

    <aside id="inspector" class="inspector hidden">
      <div class="inspector-header">
        <span id="inspectorTitle">Column Lineage</span>
        <button id="closeInspector" class="icon-btn">✕</button>
      </div>
      <div id="inspectorBody" class="inspector-body"></div>
    </aside>
  </div>

  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export type WorkflowWebviewAction =
  | { type: 'openFile'; filePath: string }
  | { type: 'runModel'; modelName: string }
  | { type: 'previewModel'; modelName: string }
  | { type: 'runSlimCi' }
  | { type: 'refresh' }
  | { type: 'openAgent'; modelName?: string; columnName?: string }
  | { type: 'traceColumn'; modelName: string; columnName: string };

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let res = '';
  for (let i = 0; i < 32; i++) {
    res += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return res;
}
