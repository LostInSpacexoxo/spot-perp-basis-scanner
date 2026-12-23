import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(join(tmpdir(), 'basis-install-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
  });
}
try {
  const packed = JSON.parse(run(npm, ['pack', '--json', '--pack-destination', temp], root))[0];
  const head = run('git', ['rev-parse', 'HEAD'], root).trim();
  for (const [kind, source] of [
    ['tarball', join(temp, packed.filename)],
    ['git', 'git+' + pathToFileURL(root).href + '#' + head],
  ]) {
    const cwd = join(temp, kind);
    await mkdir(cwd);
    await writeFile(
      join(cwd, 'package.json'),
      JSON.stringify({ name: 'install-check', version: '1.0.0', private: true, type: 'module' }),
    );
    run(npm, ['install', '--no-package-lock', source], cwd);
    const bin = join(
      cwd,
      'node_modules',
      '.bin',
      'spot-perp-basis-scanner' + (process.platform === 'win32' ? '.cmd' : ''),
    );
    assert.match(run(bin, ['--help'], cwd), /execute/);
    const fixture = join(cwd, 'node_modules', 'spot-perp-basis-scanner', 'fixtures', 'market.json');
    assert.match(
      run(bin, ['scan', '--exchanges', 'binance', '--symbols', 'ETH', '--fixture', fixture], cwd),
      /9\.73/,
    );
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import assert from 'node:assert/strict';
      import * as scanner from 'spot-perp-basis-scanner';
      for (const name of ['computeBasisMetrics','planHedgedCarry','fetchMarket','scanMarkets','createAdapters','HedgeJournal','executeHedge','cancelHedge'])
        assert.equal(typeof scanner[name], 'function', name);
      assert.equal(Object.keys(scanner.createAdapters()).length,9);
    `,
      ],
      cwd,
    );
    console.log(kind + ' install passed: CLI help, offline scan and ESM exports');
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
