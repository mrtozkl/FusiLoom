import * as vscode from 'vscode';
import { ModelPreviewResult } from '../core/dataProfiler';
import { DbtNode } from '../core/types';

export class PreviewPanel {
  public static currentPanel: PreviewPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  private constructor(panel: vscode.WebviewPanel) {
    this.panel = panel;
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  public static showResult(result: ModelPreviewResult, node?: DbtNode): void {
    if (PreviewPanel.currentPanel) {
      PreviewPanel.currentPanel.panel.reveal(vscode.ViewColumn.One);
      PreviewPanel.currentPanel.update(result, node);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'fusiloomPreview',
      `Preview: ${result.modelName}`,
      vscode.ViewColumn.One,
      { enableScripts: false }
    );

    const instance = new PreviewPanel(panel);
    PreviewPanel.currentPanel = instance;
    instance.update(result, node);
  }

  private update(result: ModelPreviewResult, node?: DbtNode): void {
    this.panel.title = `Preview: ${result.modelName}`;
    this.panel.webview.html = this.renderHtml(result, node);
  }

  private renderHtml(result: ModelPreviewResult, node?: DbtNode): string {
    if (!result.success) {
      const schemaRows = (node?.columns || [])
        .map(
          (c) => `<tr>
            <td style="padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border);"><strong>${escapeHtml(c.name)}</strong></td>
            <td style="padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border);color:var(--vscode-charts-blue, #3794ff);">${escapeHtml(c.transformation)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border);font-family:var(--vscode-editor-font-family, monospace);font-size:11px;">${escapeHtml(c.expression || '—')}</td>
          </tr>`
        )
        .join('');

      return `<!DOCTYPE html><html><body style="font-family:var(--vscode-font-family);font-size:var(--vscode-font-size,13px);background:var(--vscode-editor-background);color:var(--vscode-foreground);padding:16px;">
        <h2 style="margin-bottom:10px;font-size:14px;font-weight:600;">Data Preview: ${escapeHtml(result.modelName)}</h2>
        <div style="padding:10px 12px;border-radius:3px;background:var(--vscode-inputValidation-warningBackground);border:1px solid var(--vscode-inputValidation-warningBorder);color:var(--vscode-foreground);">
          <strong>Live warehouse preview requires a local <code>dbt</code> / <code>dbtf</code> CLI &amp; <code>profiles.yml</code>:</strong>
          <pre style="margin-top:8px;white-space:pre-wrap;font-size:12px;font-family:var(--vscode-editor-font-family, monospace);">${escapeHtml(result.errorMessage || 'dbt CLI not found')}</pre>
          <div style="margin-top:8px;font-size:12px;color:var(--vscode-descriptionForeground);">
            Tip: Set <code>fusiloom.cliPath</code> in VS Code Settings to your virtualenv <code>dbt.exe</code> or <code>dbtf</code> binary.
          </div>
        </div>
        ${
          node
            ? `<h3 style="margin:16px 0 8px;font-size:13px;font-weight:600;">Static Schema &amp; Transformations (${node.columns.length} columns)</h3>
               <table style="width:100%;border-collapse:collapse;font-size:12px;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);">
                 <thead><tr style="text-align:left;background:var(--vscode-sideBar-background);">
                   <th style="padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border);">Column</th>
                   <th style="padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border);">Type</th>
                   <th style="padding:6px 10px;border-bottom:1px solid var(--vscode-panel-border);">SQL Expression</th>
                 </tr></thead>
                 <tbody>${schemaRows}</tbody>
               </table>`
            : ''
        }
      </body></html>`;
    }

    const cols = result.profiles.map((p) => p.name);
    const profileCards = result.profiles
      .map(
        (p) => `<div class="prof-card">
          <div class="prof-name">${escapeHtml(p.name)}</div>
          <div class="prof-meta">Distinct: <strong>${p.distinctCount}</strong> | Nulls: <strong>${p.nullPct}%</strong></div>
          ${p.min !== undefined ? `<div class="prof-range">${escapeHtml(p.min)} .. ${escapeHtml(p.max || '')}</div>` : ''}
        </div>`
      )
      .join('');

    const headerCells = cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('');
    const bodyRows = result.rows
      .map(
        (r) =>
          `<tr>${cols
            .map((c) => `<td>${escapeHtml(r[c] === null || r[c] === undefined ? 'NULL' : String(r[c]))}</td>`)
            .join('')}</tr>`
      )
      .join('');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size, 13px); background: var(--vscode-editor-background); color: var(--vscode-foreground); padding: 14px; }
    h2 { font-size: 14px; font-weight: 600; margin-bottom: 10px; }
    .profiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 8px; margin-bottom: 14px; }
    .prof-card { background: var(--vscode-sideBar-background); border: 1px solid var(--vscode-panel-border); border-radius: 3px; padding: 7px 10px; font-size: 11px; }
    .prof-name { font-weight: 600; color: var(--vscode-charts-blue, #3794ff); margin-bottom: 3px; }
    .prof-meta { color: var(--vscode-descriptionForeground); }
    .prof-range { color: var(--vscode-descriptionForeground); font-size: 10px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .table-wrap { overflow: auto; border: 1px solid var(--vscode-panel-border); max-height: 65vh; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 5px 10px; border-bottom: 1px solid var(--vscode-panel-border); text-align: left; white-space: nowrap; }
    th { background: var(--vscode-sideBar-background); position: sticky; top: 0; font-weight: 600; }
    tr:hover td { background: var(--vscode-list-hoverBackground); }
  </style>
</head>
<body>
  <h2>Data Preview &amp; Column Profiling: ${escapeHtml(result.modelName)} (${result.rows.length} rows)</h2>
  <div class="profiles">${profileCards}</div>
  <div class="table-wrap">
    <table>
      <thead><tr>${headerCells}</tr></thead>
      <tbody>${bodyRows}</tbody>
    </table>
  </div>
</body>
</html>`;
  }

  public dispose(): void {
    PreviewPanel.currentPanel = undefined;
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
