const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');

async function main() {
  const extCtx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    sourcemap: true,
    logLevel: 'info',
  });

  const webviewCtx = await esbuild.context({
    entryPoints: ['webview-ui/src/main.ts'],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    outfile: 'dist/webview.js',
    sourcemap: true,
    logLevel: 'info',
  });

  const agentWebviewCtx = await esbuild.context({
    entryPoints: ['webview-ui/src/agent.ts'],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    outfile: 'dist/agent-webview.js',
    sourcemap: true,
    logLevel: 'info',
  });

  if (watch) {
    await Promise.all([extCtx.watch(), webviewCtx.watch(), agentWebviewCtx.watch()]);
    console.log('Watching for changes...');
  } else {
    await Promise.all([extCtx.rebuild(), webviewCtx.rebuild(), agentWebviewCtx.rebuild()]);
    await Promise.all([extCtx.dispose(), webviewCtx.dispose(), agentWebviewCtx.dispose()]);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
