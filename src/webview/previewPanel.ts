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
            <td style="padding:6px 10px;border-bottom:1px solid #2a2f3d;"><strong>${escapeHtml(c.name)}</strong></td>
            <td style="padding:6px 10px;border-bottom:1px solid #2a2f3d;color:#38bdf8;">${escapeHtml(c.transformation)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #2a2f3d;font-family:monospace;font-size:11px;color:#a5f3fc;">${escapeHtml(c.expression || '—')}</td>
          </tr>`
        )
        .join('');

      return `<!DOCTYPE html><html><body style="font-family:system-ui;background:#0f1117;color:#e4e7ef;padding:20px;">
        <h2 style="margin-bottom:10px;">Data Preview: ${escapeHtml(result.modelName)}</h2>
        <div style="padding:12px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.35);color:#fcd34d;">
          <strong>Live warehouse preview requires a local <code>dbt</code> / <code>dbtf</code> CLI &amp; <code>profiles.yml</code>:</strong>
          <pre style="margin-top:8px;white-space:pre-wrap;font-size:12px;color:#e4e7ef;">${escapeHtml(result.errorMessage || 'dbt CLI not found')}</pre>
          <div style="margin-top:8px;font-size:12px;color:#cbd5e1;">
            Tip: Set <code>fusiloom.cliPath</code> in VS Code Settings to your virtualenv <code>dbt.exe</code> or <code>dbtf</code> binary.
          </div>
        </div>
        ${
          node
            ? `<h3 style="margin:18px 0 8px;font-size:14px;">Static Schema &amp; Transformations (${node.columns.length} columns)</h3>
               <table style="width:100%;border-collapse:collapse;font-size:12px;background:#161922;border:1px solid #2a2f3d;border-radius:8px;">
                 <thead><tr style="text-align:left;background:rgba(255,255,255,0.03);">
                   <th style="padding:8px 10px;border-bottom:1px solid #2a2f3d;">Column</th>
                   <th style="padding:8px 10px;border-bottom:1px solid #2a2f3d;">Type</th>
                   <th style="padding:8px 10px;border-bottom:1px solid #2a2f3d;">SQL Expression</th>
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
    body { font-family: var(--vscode-font-family, system-ui, sans-serif); background: var(--vscode-editor-background, #0f1117); color: var(--vscode-editor-foreground, #e4e7ef); padding: 16px; }
    h2 { font-size: 15px; margin-bottom: 12px; }
    .profiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 8px; margin-bottom: 16px; }
    .prof-card { background: var(--vscode-sideBar-background, #161922); border: 1px solid var(--vscode-panel-border, #2a2f3d); border-radius: 8px; padding: 8px 10px; font-size: 11px; }
    .prof-name { font-weight: 600; color: #38bdf8; margin-bottom: 4px; }
    .prof-meta { color: #94a3b8; }
    .prof-range { color: #64748b; font-size: 10px; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .table-wrap { overflow: auto; border: 1px solid var(--vscode-panel-border, #2a2f3d); border-radius: 8px; max-height: 65vh; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 6px 10px; border-bottom: 1px solid var(--vscode-panel-border, #2a2f3d); text-align: left; white-space: nowrap; }
    th { background: var(--vscode-sideBar-background, #161922); position: sticky; top: 0; font-weight: 600; }
    tr:hover td { background: rgba(255,255,255,0.04); }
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
