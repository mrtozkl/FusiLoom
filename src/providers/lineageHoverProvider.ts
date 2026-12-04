import * as path from 'path';
import * as vscode from 'vscode';
import { DbtProjectGraph } from '../core/types';
import { traceColumnLineage } from '../core/lineageGraph';

export class DbtLineageHoverProvider implements vscode.HoverProvider {
  constructor(private readonly getGraph: () => DbtProjectGraph | undefined) {}

  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    const graph = this.getGraph();
    if (!graph) return undefined;

    const modelName = path.basename(document.uri.fsPath, '.sql');
    const node = graph.nodes[modelName];
    if (!node) return undefined;

    const range = document.getWordRangeAtPosition(position, /[a-zA-Z_][a-zA-Z0-9_]*/);
    if (!range) return undefined;

    const word = document.getText(range);
    const col = node.columns.find(
      (c) => c.name.toLowerCase() === word.toLowerCase()
    );
    if (!col) return undefined;

    const trace = traceColumnLineage(graph, modelName, col.name);
    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.appendMarkdown(`**dbt Column:** \`${modelName}.${col.name}\` (${col.transformation})\n\n`);

    if (col.expression) {
      md.appendCodeblock(col.expression, 'sql');
    }

    if (trace.upstreamEdges.length > 0) {
      md.appendMarkdown(`**Upstream (${trace.upstreamEdges.length}):**\n`);
      for (const e of trace.upstreamEdges.slice(0, 6)) {
        md.appendMarkdown(`- \`${e.fromModel}.${e.fromColumn}\` → \`${e.toModel}.${e.toColumn}\`\n`);
      }
    }

    if (trace.downstreamEdges.length > 0) {
      md.appendMarkdown(`\n**Downstream Impact (${trace.downstreamEdges.length}):**\n`);
      for (const e of trace.downstreamEdges.slice(0, 6)) {
        md.appendMarkdown(`- \`${e.toModel}.${e.toColumn}\` (${e.transformation})\n`);
      }
    }

    return new vscode.Hover(md, range);
  }
}

export class DbtCodeLensProvider implements vscode.CodeLensProvider {
  constructor(private readonly getGraph: () => DbtProjectGraph | undefined) {}

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const graph = this.getGraph();
    if (!graph) return [];

    const modelName = path.basename(document.uri.fsPath, '.sql');
    if (!graph.nodes[modelName]) return [];

    const topRange = new vscode.Range(0, 0, 0, 0);
    return [
      new vscode.CodeLens(topRange, {
        title: 'FusiLoom: Workflow & Column Lineage',
        command: 'fusiloom.openWorkflow',
        arguments: [{ modelName }],
      }),
      new vscode.CodeLens(topRange, {
        title: 'Ask FusiLoom Agent',
        command: 'fusiloom.openLocalAgent',
        arguments: [{ modelName }],
      }),
      new vscode.CodeLens(topRange, {
        title: 'Generate Tests',
        command: 'fusiloom.generateSchemaTests',
        arguments: [modelName],
      }),
      new vscode.CodeLens(topRange, {
        title: 'Preview Data',
        command: 'fusiloom.previewModel',
        arguments: [modelName],
      }),
      new vscode.CodeLens(topRange, {
        title: 'Run Model',
        command: 'fusiloom.runModel',
        arguments: [modelName],
      }),
    ];
  }
}
