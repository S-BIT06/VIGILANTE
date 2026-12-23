import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { buildSanitizedTestEnv, redactSecrets } from '../security/crypto.js';
import { requestSingleFileFix, type LlmConfig } from '../services/llm.js';

const execFileAsync = promisify(execFile);

export interface TirionExecutionInput {
  workspaceDir: string;
  repoFullName: string;
  branch: string;
  githubToken: string;
  taskId: string;
  filePath: string;
  sonarRule: string;
  sonarMessage: string;
  lineNumber: number;
  llmConfig: LlmConfig;
  previousFailure?: string;
  secretsToRedact: string[];
  isDryRun?: boolean;
}

export interface TirionExecutionResult {
  ok: boolean;
  diffText: string;
  testOutput: string;
  explanation: string;
  tokensUsed: number;
  costUsd: number;
  commitBranch?: string;
  failureReason?: string;
  userActionHint?: string;
}

async function runGit(cwd: string, args: string[], env?: Record<string, string>) {
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd,
    env: env ?? buildSanitizedTestEnv(),
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout, stderr };
}

export async function prepareRepositoryWorkspace(params: {
  workspaceDir: string;
  repoFullName: string;
  branch: string;
  githubToken: string;
}): Promise<void> {
  const exists = await fs
    .stat(path.join(params.workspaceDir, '.git'))
    .then(() => true)
    .catch(() => false);

  if (exists) {
    await runGit(params.workspaceDir, ['fetch', 'origin', params.branch]);
    await runGit(params.workspaceDir, ['checkout', '-f', params.branch]);
    await runGit(params.workspaceDir, ['reset', '--hard', `origin/${params.branch}`]);
    return;
  }

  await fs.mkdir(path.dirname(params.workspaceDir), { recursive: true });
  const cloneUrl = `https://x-access-token:${params.githubToken}@github.com/${params.repoFullName}.git`;
  await execFileAsync(
    'git',
    ['clone', '--depth', '1', '--branch', params.branch, cloneUrl, params.workspaceDir],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  // Immediately strip token from remote origin URL after clone
  await runGit(params.workspaceDir, [
    'remote',
    'set-url',
    'origin',
    `https://github.com/${params.repoFullName}.git`,
  ]);
}

async function readRuntimeConstraints(workspaceDir: string): Promise<string> {
  try {
    const pkgRaw = await fs.readFile(path.join(workspaceDir, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as {
      engines?: Record<string, string>;
      browserslist?: unknown;
    };
    const parts: string[] = [];
    if (pkg.engines) parts.push(`engines=${JSON.stringify(pkg.engines)}`);
    if (pkg.browserslist) parts.push(`browserslist=${JSON.stringify(pkg.browserslist)}`);
    return parts.join('; ');
  } catch {
    return '';
  }
}

async function runProjectTests(
  workspaceDir: string,
  secretsToRedact: string[],
): Promise<{ passed: boolean; output: string }> {
  const sanitizedEnv = buildSanitizedTestEnv();
  const hasPkg = await fs
    .stat(path.join(workspaceDir, 'package.json'))
    .then(() => true)
    .catch(() => false);

  if (!hasPkg) {
    return {
      passed: false,
      output: 'No package.json test harness detected; refusing unverified merge.',
    };
  }

  try {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const { stdout, stderr } = await execFileAsync(npmCmd, ['test', '--if-present'], {
      cwd: workspaceDir,
      env: sanitizedEnv,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      passed: true,
      output: redactSecrets(`${stdout}\n${stderr}`.trim(), secretsToRedact).slice(0, 8000),
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const raw = `${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`.trim();
    return {
      passed: false,
      output: redactSecrets(raw, secretsToRedact).slice(0, 8000),
    };
  }
}

export async function runTirionTask(input: TirionExecutionInput): Promise<TirionExecutionResult> {
  if (input.isDryRun) {
    return {
      ok: true,
      diffText: `--- a/${input.filePath}\n+++ b/${input.filePath}\n@@ Dry run planned target for ${input.sonarRule} @@`,
      testOutput: 'Dry run mode: repository files untouched and tests skipped.',
      explanation: `Planned single-file fix for ${input.sonarRule} in ${input.filePath}.`,
      tokensUsed: 0,
      costUsd: 0,
    };
  }

  const normalizedRel = input.filePath.replace(/^\/+/, '');
  const fullTargetPath = path.resolve(input.workspaceDir, normalizedRel);
  if (!fullTargetPath.startsWith(path.resolve(input.workspaceDir))) {
    return {
      ok: false,
      diffText: '',
      testOutput: '',
      explanation: '',
      tokensUsed: 0,
      costUsd: 0,
      failureReason: 'Target file path escapes repository workspace.',
      userActionHint: 'Verify SonarQube component path mapping for this repository.',
    };
  }

  let originalContent: string;
  try {
    originalContent = await fs.readFile(fullTargetPath, 'utf8');
  } catch {
    return {
      ok: false,
      diffText: '',
      testOutput: '',
      explanation: '',
      tokensUsed: 0,
      costUsd: 0,
      failureReason: `File "${input.filePath}" does not exist on branch ${input.branch}.`,
      userActionHint: 'Re-run SonarQube analysis on this branch or run a new Pre-scan.',
    };
  }

  const runtimeConstraints = await readRuntimeConstraints(input.workspaceDir);
  const proposal = await requestSingleFileFix({
    cfg: input.llmConfig,
    filePath: input.filePath,
    fileContent: originalContent,
    sonarRule: input.sonarRule,
    sonarMessage: input.sonarMessage,
    lineNumber: input.lineNumber,
    runtimeConstraints,
    previousFailure: input.previousFailure,
  });

  const commitBranch = `vigilante/fix-${input.taskId.slice(0, 8)}`;
  await runGit(input.workspaceDir, ['checkout', '-B', commitBranch, input.branch]);
  await fs.writeFile(fullTargetPath, proposal.updatedContent, 'utf8');

  // Strict 1-file-per-task enforcement
  const statusRes = await runGit(input.workspaceDir, ['status', '--porcelain']);
  const changedFiles = statusRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.slice(2).trim().replace(/^"|"$/g, ''));

  const unauthorizedChange = changedFiles.some((f) => f !== normalizedRel && f !== input.filePath);
  if (unauthorizedChange || changedFiles.length === 0) {
    await runGit(input.workspaceDir, ['checkout', '--', '.']);
    return {
      ok: false,
      diffText: '',
      testOutput: '',
      explanation: proposal.explanation,
      tokensUsed: proposal.tokensUsed,
      costUsd: proposal.costUsd,
      failureReason:
        changedFiles.length === 0
          ? 'Model proposed an identical file with zero diff.'
          : 'Single-file safety policy violated; changes reverted.',
      userActionHint: 'Inspect the rule complexity or adjust repository exclusions.',
    };
  }

  const diffText = createTwoFilesPatch(
    `a/${input.filePath}`,
    `b/${input.filePath}`,
    originalContent,
    proposal.updatedContent,
  );

  const testResult = await runProjectTests(input.workspaceDir, input.secretsToRedact);
  if (!testResult.passed) {
    await runGit(input.workspaceDir, ['checkout', '--', normalizedRel]);
    return {
      ok: false,
      diffText,
      testOutput: testResult.output,
      explanation: proposal.explanation,
      tokensUsed: proposal.tokensUsed,
      costUsd: proposal.costUsd,
      failureReason: 'Target repository test suite failed after applying patch.',
      userActionHint: 'Review the test failure output in Task Detail.',
    };
  }

  await runGit(input.workspaceDir, ['add', normalizedRel]);
  await runGit(input.workspaceDir, [
    '-c',
    'user.name=Vigilante Agent',
    '-c',
    'user.email=agent@vigilante.local',
    'commit',
    '-m',
    `fix(${input.sonarRule}): ${input.sonarMessage.slice(0, 68)}`,
  ]);

  const pushUrl = `https://x-access-token:${input.githubToken}@github.com/${input.repoFullName}.git`;
  await runGit(input.workspaceDir, ['push', '--force', pushUrl, commitBranch]);

  return {
    ok: true,
    diffText,
    testOutput: testResult.output,
    explanation: proposal.explanation,
    tokensUsed: proposal.tokensUsed,
    costUsd: proposal.costUsd,
    commitBranch,
  };
}
