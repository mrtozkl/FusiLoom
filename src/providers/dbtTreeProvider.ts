import * as vscode from 'vscode';
import { ColumnLineageTrace, DbtLayer, DbtNode, DbtProjectGraph } from '../core/types';

export class DbtTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly kind: 'group' | 'node' | 'column',
    public readonly node?: DbtNode,
    public readonly columnName?: string
  ) {
    super(label, collapsibleState);
  }
}

export class DbtModelsTreeProvider implements vscode.TreeDataProvider<DbtTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly getGraph: () => DbtProjectGraph | undefined) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: DbtTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: DbtTreeItem): DbtTreeItem[] {
    const graph = this.getGraph();
    if (!graph) {
      return [
        new DbtTreeItem(
          'No dbt_project.yml found',
          vscode.TreeItemCollapsibleState.None,
          'group'
        ),
      ];
    }

    if (!element) {
      const layers: { key: DbtLayer; label: string }[] = [
        { key: 'source', label: 'Sources' },
        { key: 'staging', label: 'Staging' },
        { key: 'intermediate', label: 'Intermediate' },
        { key: 'mart', label: 'Marts' },
        { key: 'other', label: 'Other Models' },
      ];

      return layers
        .filter((l) => Object.values(graph.nodes).some((n) => n.layer === l.key))
        .map((l) => {
          const item = new DbtTreeItem(
            l.label,
            vscode.TreeItemCollapsibleState.Expanded,
            'group'
          );
          item.contextValue = l.key;
          return item;
        });
    }

    if (element.kind === 'group' && element.contextValue) {
      const layer = element.contextValue as DbtLayer;
      return Object.values(graph.nodes)
        .filter((n) => n.layer === layer)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((n) => {
          const item = new DbtTreeItem(
            n.name,
            n.columns.length > 0
              ? vscode.TreeItemCollapsibleState.Collapsed
              : vscode.TreeItemCollapsibleState.None,
            'node',
            n
          );
          item.description = `${n.columns.length} cols`;
          item.contextValue = n.type;
          item.tooltip = n.description
            ? `${n.name} (${n.layer})\n\n${n.description}`
            : `${n.name} (${n.layer}) — No description in schema.yml`;
          item.iconPath = new vscode.ThemeIcon(
            n.type === 'source' ? 'database' : 'file-code'
          );
          if (n.filePath) {
            item.command = {
              command: 'vscode.open',
              title: 'Open Model',
              arguments: [vscode.Uri.file(n.filePath)],
            };
          }
          return item;
        });
    }

    if (element.kind === 'node' && element.node) {
      return element.node.columns.map((c) => {
        const item = new DbtTreeItem(
          c.name,
          vscode.TreeItemCollapsibleState.None,
          'column',
          element.node,
          c.name
        );
        item.description = c.transformation;
        item.iconPath = new vscode.ThemeIcon('symbol-field');
        item.command = {
          command: 'fusiloom.showColumnLineage',
          title: 'Trace Column Lineage',
          arguments: [element.node!.id, c.name],
        };
        return item;
      });
    }

    return [];
  }
}

export class ColumnLineageTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private currentTrace: ColumnLineageTrace | undefined;

  setTrace(trace: ColumnLineageTrace): void {
    this.currentTrace = trace;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (!this.currentTrace) {
      const item = new vscode.TreeItem(
        'Click any column to trace lineage',
        vscode.TreeItemCollapsibleState.None
      );
      return [item];
    }

    if (!element) {
      const target = new vscode.TreeItem(
        `Target: ${this.currentTrace.targetModel}.${this.currentTrace.targetColumn}`,
        vscode.TreeItemCollapsibleState.None
      );
      target.iconPath = new vscode.ThemeIcon('target');

      const up = new vscode.TreeItem(
        `Upstream (${this.currentTrace.upstreamEdges.length})`,
        vscode.TreeItemCollapsibleState.Expanded
      );
      up.contextValue = 'upstream';

      const down = new vscode.TreeItem(
        `Downstream Impact (${this.currentTrace.downstreamEdges.length})`,
        vscode.TreeItemCollapsibleState.Expanded
      );
      down.contextValue = 'downstream';

      return [target, up, down];
    }

    if (element.contextValue === 'upstream') {
      return this.currentTrace.upstreamEdges.map((e) => {
        const item = new vscode.TreeItem(
          `${e.fromModel}.${e.fromColumn} → ${e.toModel}.${e.toColumn}`,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = e.transformation;
        item.iconPath = new vscode.ThemeIcon('arrow-left');
        return item;
      });
    }

    if (element.contextValue === 'downstream') {
      return this.currentTrace.downstreamEdges.map((e) => {
        const item = new vscode.TreeItem(
          `${e.fromModel}.${e.fromColumn} → ${e.toModel}.${e.toColumn}`,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = e.transformation;
        item.iconPath = new vscode.ThemeIcon('arrow-right');
        return item;
      });
    }

    return [];
  }
}
