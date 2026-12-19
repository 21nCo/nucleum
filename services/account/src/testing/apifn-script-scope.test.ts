import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const accountDir = new URL('../../', import.meta.url);
const scriptOptIn = /allow[-_]?scripts/gi;
const runners = [
  ['run-apifn-memory.ts', 'account'],
  ['run-apifn-multiregion.ts', 'multi-region'],
  ['run-apifn-ratelimit.ts', 'rate-limit']
] as const;
const databaseScripts = ['test:e2e:apifn:postgres', 'test:e2e:apifn:dynamodb'];

/** Reads a file relative to the account workspace. */
function readAccountFile(path: string): string {
  return readFileSync(new URL(path, accountDir), 'utf8');
}

describe('ApiFn collection script opt-in', () => {
  it.each(runners)('opts %s into its fixed %s collection', (runner, collection) => {
    const source = readAccountFile(`src/testing/${runner}`);
    expect(source).toMatch(new RegExp(
      `\\brunCli\\(\\[\\s*'test',\\s*'\\.apifn/${collection}',\\s*'--allow-scripts',`
    ));
    expect(source).toContain("cwd: fileURLToPath(new URL('../../', import.meta.url))");
  });

  it.each(databaseScripts)('opts %s into the fixed account collection', (script) => {
    const { scripts } = JSON.parse(readAccountFile('package.json')) as { scripts: Record<string, string> };
    expect(scripts[script]).toMatch(/\bapifn test \.apifn\/account --allow-scripts .*--env-var "baseUrl=\$ACCOUNT_E2E_BASE_URL" /);
  });

  it('keeps opt-ins out of other account service code and configuration', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: accountDir, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
    const expectedCounts = new Map<string, number>([
      ['package.json', databaseScripts.length],
      ...runners.map(([runner]): [string, number] => [`src/testing/${runner}`, 1])
    ]);
    for (const path of files) {
      if (path === 'src/testing/apifn-script-scope.test.ts' || path.endsWith('.md')) continue;
      expect(readAccountFile(path).match(scriptOptIn) ?? [], path).toHaveLength(expectedCounts.get(path) ?? 0);
    }
  });
});
