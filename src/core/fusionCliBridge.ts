import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface FusionCliStatus {
  available: boolean;
  executable: string;
  version?: string;
  isFusion?: boolean;
}

function usesPythonOnlyAdapter(projectRoot?: string): boolean {
  if (!projectRoot) return false;
  try {
    const projYml = path.join(projectRoot, 'dbt_project.yml');
    if (!fs.existsSync(projYml)) return false;
    const projText = fs.readFileSync(projYml, 'utf8');
    const profileMatch = projText.match(/^\s*profile:\s*['"]?([^'"\r\n]+)['"]?/m);
    if (!profileMatch) return false;
    const profileName = profileMatch[1].trim();

    const profilesCandidates = [
      path.join(projectRoot, 'profiles.yml'),
      path.join(os.homedir(), '.dbt', 'profiles.yml'),
    ];
    for (const pFile of profilesCandidates) {
      if (!fs.existsSync(pFile)) continue;
      const pText = fs.readFileSync(pFile, 'utf8');
      if (pText.includes(profileName) && /^\s*type:\s*(trino|oracle|duckdb|spark|athena)\b/m.test(pText)) {
        return true;
      }
    }
  } catch {
    // Ignore parse errors
  }
  return false;
}

function findVenvExecutables(projectRoot?: string): string[] {
  const found: string[] = [];
  if (!projectRoot) return found;

  // Check projectRoot and its parent directory (for multi-project workspaces sharing a .venv)
  const searchDirs = [projectRoot, path.dirname(projectRoot)];
  for (const dir of searchDirs) {
    const candidates = [
      path.join(dir, '.venv', 'Scripts', 'dbt.exe'),
      path.join(dir, 'venv', 'Scripts', 'dbt.exe'),
      path.join(dir, '.venv', 'bin', 'dbt'),
      path.join(dir, 'venv', 'bin', 'dbt'),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) found.push(p);
    }
  }
  return found;
}

export function resolveCliCandidates(cliPath: string, projectRoot?: string): string[] {
  const candidates: string[] = [];
  const venvExes = findVenvExecutables(projectRoot);
  const preferVenv = usesPythonOnlyAdapter(projectRoot);

  if (preferVenv) {
    candidates.push(...venvExes);
  }
  if (cliPath !== 'dbt') {
    candidates.push(cliPath);
  }
  if (!preferVenv) {
    candidates.push(...venvExes);
  }
  candidates.push('dbtf', 'dbt');
  return Array.from(new Set(candidates));
}

export async function detectFusionCli(
  cliPath = 'dbt',
  projectRoot?: string
): Promise<FusionCliStatus> {
  const candidates = resolveCliCandidates(cliPath, projectRoot);

  for (const cmd of candidates) {
    try {
      const { stdout, stderr } = await execFileAsync(cmd, ['--version'], {
        timeout: 4000,
        shell: process.platform === 'win32',
      });
      const out = (stdout || stderr || '').trim();
      const firstLine = out.split(/\r?\n/)[0] || out;
      const isFusion = /fusion|dbt-fusion|2\./i.test(out);
      return {
        available: true,
        executable: cmd,
        version: firstLine.slice(0, 120),
        isFusion,
      };
    } catch {
      // Try next candidate
    }
  }

  return {
    available: false,
    executable: cliPath,
  };
}

export async function runFusionCliCommand(
  cliPath: string,
  args: string[],
  cwd: string
): Promise<{ success: boolean; stdout: string; stderr: string }> {
  const status = await detectFusionCli(cliPath, cwd);
  const exe = status.available ? status.executable : cliPath;

  try {
    const { stdout, stderr } = await execFileAsync(exe, args, {
      cwd,
      timeout: 60000,
      shell: process.platform === 'win32',
    });
    return { success: true, stdout, stderr };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      success: false,
      stdout: e.stdout || '',
      stderr: e.stderr || e.message || 'Unknown CLI error',
    };
  }
}
