import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = readFileSync(path.join(repoRoot, '.github', 'workflows', 'pr-check.yml'), 'utf8');

const jobBlock = (jobName) => {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  if (start === -1) throw new Error(`Missing workflow job: ${jobName}`);
  const relativeEnd = lines.slice(start + 1).findIndex((line) => /^  \S/.test(line));
  const end = relativeEnd === -1 ? lines.length : start + 1 + relativeEnd;
  return lines.slice(start + 1, end).join('\n');
};

describe('release contributor workflow contract', () => {
  it('validates imported release records locally without a repository token', () => {
    const job = jobBlock('release-content');
    expect(job).toContain('persist-credentials: false');
    expect(job).toContain('release:validate -- --changed-content --null');
    expect(job).not.toContain('pull-requests:');
    expect(job).not.toContain('GITHUB_TOKEN');
    expect(job).not.toContain('validate-release-contributors.mjs');
  });
});
