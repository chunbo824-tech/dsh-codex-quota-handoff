import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const workspaceKey = (path) => process.platform === 'win32' ? path.toLowerCase() : path;
const absolute = (value) => typeof value === 'string' && isAbsolute(value);
const identifier = (value) => typeof value === 'string' && Boolean(value.trim());

export function resolveDartRecovery(input) {
  if (input === undefined) return null;
  if (!absolute(input?.pythonExecutable) || !Array.isArray(input.workspaces)) {
    throw new TypeError('dartRecovery requires an absolute pythonExecutable and a workspaces array');
  }
  const bindings = new Map();
  for (const entry of input.workspaces) {
    if (!absolute(entry?.workspace) || !absolute(entry.database) || !identifier(entry.projectId)
      || (entry.taskId !== undefined && !identifier(entry.taskId))) {
      throw new TypeError('dartRecovery workspaces require absolute workspace/database paths and a projectId');
    }
    const key = workspaceKey(realpathSync.native(entry.workspace));
    if (bindings.has(key)) throw new TypeError('duplicate dartRecovery workspace');
    bindings.set(key, {
      database: entry.database,
      projectId: entry.projectId,
      taskId: entry.taskId,
    });
  }
  return { pythonExecutable: input.pythonExecutable, bindings };
}

function unavailable(code, message) {
  return { ok: false, primary_code: code, errors: [{ code, message }] };
}

export async function readDartRecovery(config, workspace) {
  try {
    const key = workspaceKey(realpathSync.native(workspace));
    const binding = config?.bindings.get(key);
    if (!binding) return unavailable('E_DART_UNBOUND', 'Configure a DART recovery binding for this workspace.');
    const args = [
      '-I', '-B', '-m', 'dart_core.recovery_package',
      `--database=${binding.database}`, `--project-id=${binding.projectId}`,
    ];
    if (binding.taskId !== undefined) args.push(`--task-id=${binding.taskId}`);
    const { stdout } = await execute(config.pythonExecutable, args, {
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const result = JSON.parse(stdout);
    if (result?.schema !== 'dart.recovery-package' || result.version !== 1
      || typeof result.context !== 'string' || !result.context.trim()) {
      return unavailable('E_DART_PROTOCOL', 'DART returned an unsupported recovery package.');
    }
    return { ok: true, package: result };
  } catch {
    return unavailable('E_DART_UNAVAILABLE', 'DART could not read and verify the configured SQLite state.');
  }
}
