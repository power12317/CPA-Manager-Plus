import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowDir = path.join(repoRoot, '.github', 'workflows');
const readWorkflow = (name) => readFileSync(path.join(workflowDir, name), 'utf8');
const dependabotConfig = readFileSync(path.join(repoRoot, '.github', 'dependabot.yml'), 'utf8');

const workflows = Object.fromEntries(
  readdirSync(workflowDir)
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => [file, parse(readWorkflow(file))])
);

const jobBlock = (workflow, jobName) => {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  if (start === -1) throw new Error(`Missing workflow job: ${jobName}`);
  const relativeEnd = lines.slice(start + 1).findIndex((line) => /^  \S/.test(line));
  const end = relativeEnd === -1 ? lines.length : start + 1 + relativeEnd;
  return lines.slice(start + 1, end).join('\n');
};

describe('GitHub Actions workflow integrity', () => {
  it('reserves the production image for main even on manual workflow dispatch', () => {
    const workflow = readWorkflow('docker-publish.yml');
    expect(workflow).toContain('branches: [main]');
    expect(workflow).toContain(
      "if: github.repository == 'power12317/CPA-Manager-Plus' && github.ref == 'refs/heads/main'"
    );
    expect(workflow).not.toContain('codex-runtime');
    expect(workflow).toContain(
      "type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}"
    );
  });

  it('publishes latest and the original SHA tag and keeps one standalone Compose file', () => {
    const workflow = readWorkflow('docker-publish.yml');
    expect(workflow).not.toContain('type=raw,value=main');
    expect(workflow).toContain('type=raw,value=latest');
    expect(workflow).toContain('type=sha,format=long');
    expect(workflow).toContain('SOURCE_COMMIT=${{ github.sha }}');
    expect(workflow).toContain('platforms: linux/amd64,linux/arm64');
    expect(existsSync(path.join(workflowDir, 'docker-codex-runtime.yml'))).toBe(false);
    expect(existsSync(path.join(workflowDir, 'docker-basispoints.yml'))).toBe(false);
    const composeFiles = readdirSync(repoRoot).filter((file) =>
      /^(?:docker-)?compose.*\.ya?ml$/.test(file)
    );
    expect(composeFiles).toEqual(['docker-compose.yml']);
    const compose = readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
    expect(compose).toContain('image: ${CPAMP_IMAGE:-ghcr.io/power12317/cpa-manager-plus:latest}');
    expect(compose).toContain('pull_policy: always');
    expect(compose).not.toMatch(/^  (?:cli-proxy-api|codex-master):/m);
    expect(compose).not.toMatch(/^\s+(?:include|extends|build):/m);
  });

  it('embeds the official stable version independently from the fork source commit', () => {
    const workflow = parse(readWorkflow('docker-publish.yml'));
    const publish = workflow.jobs.publish;
    const stableVersions = readdirSync(path.join(repoRoot, 'docs', 'release-notes'))
      .map((file) => /^v(\d+)\.(\d+)\.(\d+)-en\.md$/.exec(file))
      .filter(Boolean)
      .map((match) => match.slice(1).map(Number))
      .sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
    const latestVersion = stableVersions[0].join('.');
    expect(publish.env.RELEASE_TAG).toBe(`v${latestVersion}`);
    expect(publish.env.RELEASE_VERSION).toBe(latestVersion);

    const build = publish.steps.find((step) => step.id === 'build');
    expect(build.with['build-args'].trim().split('\n')).toEqual([
      'VERSION=${{ env.RELEASE_TAG }}',
      'SOURCE_COMMIT=${{ github.sha }}',
    ]);
    const metadata = publish.steps.find((step) => step.id === 'meta');
    expect(metadata.with.labels).toContain(
      'org.opencontainers.image.version=${{ env.RELEASE_VERSION }}'
    );
  });

  it('keeps automatic, manual and reusable workflow permissions scoped to the fork', () => {
    expect(Object.keys(workflows).sort()).toEqual([
      'docker-publish.yml',
      'issue-check.yml',
      'pr-check.yml',
      'security.yml',
    ]);
    const writers = [];
    const calls = [];
    for (const [file, workflow] of Object.entries(workflows)) {
      expect(workflow.permissions).toEqual(file === 'issue-check.yml' ? {} : { contents: 'read' });
      for (const [name, job] of Object.entries(workflow.jobs)) {
        const permissions = job.permissions ?? workflow.permissions;
        for (const [scope, level] of Object.entries(permissions)) {
          if (level !== 'read') writers.push([file, name, scope, level]);
        }
        if (job.uses) {
          calls.push(job.uses);
          expect(job.secrets).toBeUndefined();
          const target = job.uses.replace(/^\.\/\.github\/workflows\//, '');
          expect(workflows[target]?.on).toHaveProperty('workflow_call');
        }
        for (const dependency of [job.needs ?? []].flat()) {
          expect(Object.hasOwn(workflow.jobs, dependency)).toBe(true);
        }
        for (const step of job.steps ?? []) {
          if (step.uses) expect(step.uses).toMatch(/^(actions|docker)\/[\w-]+@[a-f0-9]{40}$/);
        }
      }
    }
    expect(calls).toEqual(['./.github/workflows/security.yml']);
    expect(writers.sort()).toEqual([
      ['docker-publish.yml', 'publish', 'packages', 'write'],
      ['issue-check.yml', 'check', 'issues', 'write'],
    ]);
  });

  it('confines issue labels and comments to the event repository on this fork', () => {
    const issues = workflows['issue-check.yml'];
    expect(issues.on).toEqual({ issues: { types: ['opened', 'edited'] } });
    expect(issues.jobs.check.if).toBe("github.repository == 'power12317/CPA-Manager-Plus'");
    const script = issues.jobs.check.steps[0].with.script;
    const calls = [...script.matchAll(/github\.rest\.issues\.\w+\(\{([^}]+)\}/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const [, args] of calls) {
      expect(args).toContain('owner: context.repo.owner');
      expect(args).toContain('repo: context.repo.repo');
    }
  });

  it('logs in and pushes only to the fork GHCR package, never from PR checks or tags', () => {
    const docker = workflows['docker-publish.yml'];
    expect(docker.on).toMatchObject({ push: { branches: ['main'] }, workflow_dispatch: null });
    expect(docker.on.push.paths).toEqual([
      'apps/manager-server/**',
      'apps/web/**',
      'package*.json',
      'Dockerfile.manager-server',
      '.dockerignore',
    ]);
    const { publish } = docker.jobs;
    expect(publish.env.IMAGE).toBe('ghcr.io/power12317/cpa-manager-plus');
    const steps = Object.values(workflows).flatMap((workflow) =>
      Object.values(workflow.jobs).flatMap((job) => job.steps ?? [])
    );
    const uses = (action) => steps.filter((step) => step.uses?.startsWith(action + '@'));
    const logins = uses('docker/login-action');
    expect(logins).toHaveLength(1);
    expect(publish.steps).toContain(logins[0]);
    expect(logins[0].with).toEqual({
      registry: 'ghcr.io',
      username: '${{ github.actor }}',
      password: '${{ secrets.GITHUB_TOKEN }}',
    });
    const meta = publish.steps.find((step) => step.id === 'meta');
    expect(meta.with.images).toBe('${{ env.IMAGE }}');
    expect(meta.with.flavor).toBe('latest=false');
    expect(meta.with.tags.trim().split('\n')).toEqual([
      "type=raw,value=latest,enable=${{ github.ref == 'refs/heads/main' }}",
      'type=sha,format=long',
    ]);
    const builds = uses('docker/build-push-action');
    const build = publish.steps.find((step) => step.id === 'build');
    expect(builds.filter((step) => step.with.push !== false)).toEqual([build]);
    expect(build.with.push).toBe(true);
    expect(build.with.tags).toBe('${{ steps.meta.outputs.tags }}');
    const prBuild = workflows['pr-check.yml'].jobs['docker-build'].steps.find((step) =>
      builds.includes(step)
    );
    expect(prBuild.with.push).toBe(false);
  });

  it('ignores PR text edits and does not duplicate the main image build', () => {
    const workflow = workflows['pr-check.yml'];
    expect(workflow.on.pull_request).toEqual({ branches: ['main'] });
    expect(workflow.on.push.branches).toEqual(['main']);
    expect(workflow.on.push['paths-ignore']).toContain('.github/**');
    expect(workflow.jobs['docker-build'].if).toContain("github.event_name == 'pull_request'");
  });

  it('keeps the Demo build inside the stable required-check aggregate', () => {
    const workflow = readWorkflow('pr-check.yml');
    const demoJob = jobBlock(workflow, 'demo');
    const requiredJob = jobBlock(workflow, 'required');

    expect(demoJob).toContain('name: Demo');
    expect(demoJob).toContain('npm --workspace apps/web run build:demo:bundle');
    expect(demoJob).not.toContain('docs');
    expect(requiredJob).toContain('\n      - demo\n');
    expect(requiredJob).toContain("DEMO_RESULT: ${{ needs['demo'].result }}");
    expect(requiredJob).toContain('"Demo:${DEMO_RESULT}"');
  });

  it('gates affected dependency checks and keeps a manual full run', () => {
    const workflow = parse(readWorkflow('pr-check.yml'));
    const security = parse(readWorkflow('security.yml'));

    expect(workflow.jobs.security.uses).toBe('./.github/workflows/security.yml');
    expect(workflow.jobs.security.needs).toBe('changes');
    expect(workflow.jobs.security.if).toBe(
      "needs.changes.outputs.npm == 'true' || needs.changes.outputs.go == 'true'"
    );
    for (const name of ['npm', 'go']) {
      expect(workflow.jobs.security.with[name]).toContain(
        `needs.changes.outputs.${name} == 'true'`
      );
      expect(security.jobs[name].if).toContain(`workflow_dispatch' || inputs.${name}`);
    }
    expect(workflow.jobs.security['continue-on-error']).toBeUndefined();
    expect(workflow.jobs.required.needs).toContain('security');
    expect(workflow.jobs.required.if).toContain('always()');
    expect(security.on).toHaveProperty('workflow_call');
    expect(security.on).not.toHaveProperty('schedule');
    expect(security.on).toHaveProperty('workflow_dispatch');
  });

  it.each([
    ['true', 'false', 'success', true],
    ['false', 'true', 'success', true],
    ['true', 'true', 'failure', false],
    ['false', 'true', 'cancelled', false],
    ['true', 'false', 'skipped', false],
    ['true', 'true', undefined, false],
    ['false', 'false', 'skipped', true],
    ['false', 'false', 'failure', false],
    ['', 'false', 'skipped', false],
  ])(
    'verifies the expected dependency result for npm=%s go=%s result=%s',
    (npm, go, securityResult, passes) => {
      const workflow = parse(readWorkflow('pr-check.yml'));
      const step = workflow.jobs.required.steps.find(
        (candidate) => candidate.name === 'Verify applicable checks'
      );
      expect(step.env.SECURITY_RESULT).toBe('${{ needs.security.result }}');
      const env = {
        ...process.env,
        ...Object.fromEntries(Object.keys(step.env).map((key) => [key, 'skipped'])),
        CHANGES_RESULT: 'success',
        CHECK_NPM: npm,
        CHECK_GO: go,
      };
      if (securityResult === undefined) delete env.SECURITY_RESULT;
      else env.SECURITY_RESULT = securityResult;

      const result = spawnSync('bash', ['-c', step.run], { env, encoding: 'utf8' });
      expect(result.error).toBeUndefined();
      if (passes) expect(result.status, result.stderr).toBe(0);
      else expect(result.status).not.toBe(0);
    }
  );

  it('keeps release content validation inside the stable required-check aggregate', () => {
    const workflow = readWorkflow('pr-check.yml');
    const releaseJob = jobBlock(workflow, 'release-content');
    const requiredJob = jobBlock(workflow, 'required');

    expect(releaseJob).toContain('name: Release Content');
    expect(releaseJob).toContain('--changed-content --null');
    expect(releaseJob).toContain('--diff-filter=A -z');
    expect(requiredJob).toContain('- release-content');
    expect(requiredJob).toContain("RELEASE_CONTENT_RESULT: ${{ needs['release-content'].result }}");
    expect(requiredJob).toContain('"Release Content:${RELEASE_CONTENT_RESULT}"');
  });

  it('runs repository-level release and installer tests from the root test entry', () => {
    const packageJson = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    expect(packageJson.scripts.test).toContain('test:web');
    expect(packageJson.scripts.test).toContain('test:repo');
    expect(packageJson.scripts['test:repo']).toBe(
      'vitest run tests/*.test.mjs --exclude tests/nativeControlScripts.test.mjs'
    );
  });

  it('uses NUL-delimited Git paths before classification and release validation', () => {
    const workflow = readWorkflow('pr-check.yml');

    expect(workflow).toContain('git diff --name-only --no-renames -z');
    expect(workflow).toContain('git show --pretty=format: --name-only --no-renames -z');
    expect(workflow).toContain('classify-pr-checks.mjs --null');
  });

  it('targets the fork main branch for Actions dependency updates', () => {
    expect(dependabotConfig).toContain('package-ecosystem: github-actions');
    expect(dependabotConfig).toContain('target-branch: main');
    expect(dependabotConfig).toContain('interval: weekly');
  });
});
