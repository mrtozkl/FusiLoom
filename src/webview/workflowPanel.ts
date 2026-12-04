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
      --bg: var(--vscode-editor-background);
      --panel: var(--vscode-sideBar-background, var(--vscode-editorWidget-background));
      --widget: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
      --border: var(--vscode-panel-border, var(--vscode-widget-border));
      --widget-border: var(--vscode-editorWidget-border, var(--vscode-panel-border));
      --text: var(--vscode-foreground, var(--vscode-editor-foreground));
      --muted: var(--vscode-descriptionForeground);
      --accent: var(--vscode-focusBorder, #007fd4);
      --upstream: var(--vscode-charts-blue, #3794ff);
      --downstream: var(--vscode-charts-orange, #cca700);
      --src-color: var(--vscode-charts-green, #89d185);
      --stg-color: var(--vscode-charts-blue, #3794ff);
      --int-color: var(--vscode-charts-purple, #b180d7);
      --mart-color: var(--vscode-charts-yellow, #cca700);
      --other-color: var(--vscode-descriptionForeground, #8c8c8c);
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 13px);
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
      gap: 8px;
      padding: 5px 10px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
      z-index: 10;
    }
    .brand {
      font-weight: 600;
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--text);
      padding-right: 6px;
      border-right: 1px solid var(--border);
    }
    .badge {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 2px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .search {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground, var(--text));
      border: 1px solid var(--vscode-input-border, var(--border));
      border-radius: 2px;
      padding: 3px 8px;
      font-size: 12px;
      font-family: inherit;
      width: 190px;
      outline: none;
    }
    .search::placeholder { color: var(--vscode-input-placeholderForeground, var(--muted)); }
    .search:focus { border-color: var(--accent); }
    .tabs {
      display: flex;
      align-items: center;
      gap: 2px;
      padding-right: 6px;
      border-right: 1px solid var(--border);
    }
    .tab-btn {
      font-size: 11px;
      font-family: inherit;
      padding: 4px 8px;
      border: none;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: var(--vscode-panelTitle-inactiveForeground, var(--muted));
      cursor: pointer;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .tab-btn:hover { color: var(--text); }
    .tab-btn.active {
      color: var(--vscode-panelTitle-activeForeground, var(--text));
      border-bottom-color: var(--vscode-panelTitle-activeBorder, var(--accent));
      font-weight: 600;
    }
    .filters { display: flex; gap: 2px; }
    .pill {
      font-size: 11px;
      font-family: inherit;
      padding: 2px 7px;
      border-radius: 2px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
    }
    .pill:hover {
      background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.14));
      color: var(--text);
    }
    .pill.active {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground, var(--text));
      border-color: var(--vscode-contrastBorder, transparent);
      font-weight: 600;
    }
    .spacer { flex: 1; }
    .btn {
      font-size: 11px;
      font-family: inherit;
      padding: 3px 9px;
      border-radius: 2px;
      border: 1px solid var(--vscode-button-border, transparent);
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground, var(--text));
      cursor: pointer;
    }
    .btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .btn-primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground); }
    .slim-badge {
      font-size: 9px;
      padding: 0 4px;
      border-radius: 2px;
      font-weight: 600;
      text-transform: uppercase;
    }
    .slim-modified {
      background: var(--vscode-inputValidation-warningBackground, rgba(204, 167, 0, 0.2));
      color: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d);
      border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(204, 167, 0, 0.5));
    }
    .slim-impacted {
      background: var(--vscode-inputValidation-infoBackground, rgba(55, 148, 255, 0.15));
      color: var(--vscode-charts-blue, #3794ff);
      border: 1px solid var(--vscode-inputValidation-infoBorder, rgba(55, 148, 255, 0.4));
    }
    .mesh-badge {
      font-size: 9px;
      padding: 0 4px;
      border-radius: 2px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .subview {
      flex: 1;
      overflow-y: auto;
      padding: 14px 18px;
      display: none;
    }
    .subview.active { display: block; }
    .catalog-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12px;
      background: var(--bg);
      border: 1px solid var(--border);
    }
    .catalog-table th, .catalog-table td {
      padding: 6px 10px;
      border-bottom: 1px solid var(--border);
      text-align: left;
    }
    .catalog-table th {
      background: var(--panel);
      font-size: 11px;
      font-weight: 600;
      color: var(--muted);
    }
    .catalog-table tr:hover td { background: var(--vscode-list-hoverBackground); }
    .ci-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 12px;
      margin-bottom: 14px;
    }
    .ci-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 12px;
    }
    .ci-card h3 { font-size: 12px; font-weight: 600; margin-bottom: 8px; }
    .ci-item {
      padding: 5px 8px;
      border-radius: 2px;
      background: var(--vscode-list-hoverBackground, rgba(128,128,128,0.08));
      margin-bottom: 4px;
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
      background-color: var(--bg);
      background-image:
        linear-gradient(to right, var(--vscode-editorIndentGuide-background1, rgba(128,128,128,0.07)) 1px, transparent 1px),
        linear-gradient(to bottom, var(--vscode-editorIndentGuide-background1, rgba(128,128,128,0.07)) 1px, transparent 1px);
      background-size: 24px 24px;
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
      background: var(--widget);
      border: 1px solid var(--widget-border);
      border-radius: 3px;
      box-shadow: 0 2px 6px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.2));
      transition: opacity 0.12s, border-color 0.12s;
      user-select: none;
    }
    .node.dimmed { opacity: 0.3; }
    .node.selected { border-color: var(--accent); outline: 1px solid var(--accent); }
    .node-header {
      padding: 6px 8px;
      border-bottom: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: move;
      border-top-left-radius: 2px;
      border-top-right-radius: 2px;
    }
    .node-title-wrap { display: flex; align-items: center; gap: 6px; overflow: hidden; }
    .layer-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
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
    .node-actions { display: flex; gap: 2px; align-items: center; }
    .icon-btn {
      background: transparent;
      border: none;
      color: var(--vscode-icon-foreground, var(--muted));
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 2px;
    }
    .icon-btn:hover {
      background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,0.18));
      color: var(--text);
    }
    .node-meta {
      padding: 3px 8px;
      font-size: 10px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      border-bottom: 1px solid var(--border);
    }
    .col-list {
      max-height: 190px;
      overflow-y: auto;
      padding: 2px 0;
    }
    .col-row {
      padding: 3px 8px;
      font-size: 11px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      cursor: pointer;
      gap: 6px;
    }
    .col-row:hover { background: var(--vscode-list-hoverBackground); }
    .col-row.col-target {
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
      font-weight: 600;
    }
    .col-row.col-upstream {
      background: var(--vscode-list-inactiveSelectionBackground, rgba(55, 148, 255, 0.14));
      color: var(--upstream);
    }
    .col-row.col-downstream {
      background: var(--vscode-list-inactiveSelectionBackground, rgba(204, 167, 0, 0.14));
      color: var(--downstream);
    }
    .col-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .col-tag {
      font-size: 9px;
      padding: 0 4px;
      border-radius: 2px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
      opacity: 0.85;
      flex-shrink: 0;
    }
    .inspector {
      width: 300px;
      background: var(--panel);
      border-left: 1px solid var(--border);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .inspector.hidden { display: none; }
    .inspector-header {
      padding: 7px 10px;
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .inspector-body {
      padding: 10px;
      overflow-y: auto;
      flex: 1;
      font-size: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .section-title {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .trace-item {
      padding: 5px 8px;
      border-radius: 2px;
      background: var(--bg);
      border: 1px solid var(--border);
      margin-bottom: 4px;
      cursor: pointer;
    }
    .trace-item:hover {
      background: var(--vscode-list-hoverBackground);
      border-color: var(--accent);
    }
    .code-expr {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      background: var(--vscode-textCodeBlock-background, var(--bg));
      border: 1px solid var(--border);
      padding: 6px 8px;
      border-radius: 2px;
      word-break: break-word;
      color: var(--vscode-textPreformat-foreground, var(--text));
    }
    .empty-state {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--muted);
      font-size: 12px;
      pointer-events: none;
    }
    .perf-banner {
      position: absolute;
      bottom: 10px;
      left: 10px;
      background: var(--widget);
      border: 1px solid var(--widget-border);
      border-radius: 2px;
      padding: 4px 10px;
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
    <div class="tabs" id="viewTabs">
      <button class="tab-btn active" data-view="dag">Workflow</button>
      <button class="tab-btn" data-view="catalog">Catalog</button>
      <button class="tab-btn" data-view="docs">Docs</button>
      <button class="tab-btn" data-view="slimci" id="slimCiTab">Slim CI</button>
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
    <button id="clearTraceBtn" class="btn">Clear</button>
    <button id="fitBtn" class="btn">Fit</button>
    <button id="refreshBtn" class="btn">Refresh</button>
    <button id="agentBtn" class="btn btn-primary">Ask Copilot</button>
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
    <div id="docsView" class="subview"></div>
    <div id="slimCiView" class="subview"></div>

    <aside id="inspector" class="inspector hidden">
      <div class="inspector-header">
        <span id="inspectorTitle">Column Lineage</span>
        <button id="closeInspector" class="icon-btn" title="Close"><svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 8.707l3.646 3.647.708-.707L8.707 8l3.647-3.646-.707-.708L8 7.293 4.354 3.646l-.707.708L7.293 8l-3.646 3.646.707.708L8 8.707z"/></svg></button>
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
  | { type: 'generateDocs'; modelName: string }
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
