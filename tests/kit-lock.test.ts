import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { installKit } from '../skills/actua11y/_lib/_scratch.ts';
import { tempDir } from './_fixtures.ts';

const kitDir = join(import.meta.dirname, '..', 'skills', 'actua11y', 'kit');
const repoModules = join(import.meta.dirname, '..', 'node_modules');

interface Manifest {
  dependencies?: Record<string, string>;
}

interface LockEntry {
  version?: string;
  resolved?: string;
  integrity?: string;
  dependencies?: Record<string, string>;
}

interface Lock {
  lockfileVersion: number;
  packages: Record<string, LockEntry>;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const manifest = (): Manifest => readJson<Manifest>(join(kitDir, 'package.json'));
const lock = (): Lock => readJson<Lock>(join(kitDir, 'package-lock.json'));
const EXACT = /^\d+\.\d+\.\d+$/;

// Puts a folder of fake commands first on PATH for one call.
const withPath = <T>(bin: string, run: () => T): T => {
  const path = process.env['PATH'] ?? '';
  process.env['PATH'] = `${bin}:${path}`;
  try {
    return run();
  } finally {
    process.env['PATH'] = path;
  }
};

// A lockfile key is a path like node_modules/a/node_modules/@scope/b, and the package is whatever follows the last node_modules/.
const packageName = (path: string): string => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);

test('the kit pins every package it installs to an exact version and an integrity hash', () => {
  const dependencies = manifest().dependencies ?? {};
  assert.ok(Object.keys(dependencies).length > 0, 'the kit names its packages');
  for (const [name, version] of Object.entries(dependencies)) assert.match(version, EXACT, `${name} is pinned exactly, not to a range`);
  assert.ok(dependencies['axe-core'], 'axe-core is pinned directly, so @axe-core/playwright\'s ~ range can\'t float it');
  const { lockfileVersion, packages } = lock();
  assert.equal(lockfileVersion, 3);
  assert.deepEqual(packages['']?.dependencies, dependencies, 'the lockfile was made from this package.json');
  const installed = Object.entries(packages).filter(([path]) => path !== '');
  assert.ok(installed.length > 0);
  for (const [path, entry] of installed) {
    assert.match(entry.version ?? '', EXACT, `${path} has an exact version`);
    assert.ok(entry.resolved?.startsWith('https://registry.npmjs.org/'), `${path} comes from the public registry`);
    assert.match(entry.integrity ?? '', /^sha512-/, `${path} carries an integrity hash`);
  }
  for (const [name, version] of Object.entries(dependencies)) assert.equal(packages[`node_modules/${name}`]?.version, version, `${name} is locked at the version package.json names`);
});

test('every run installs exactly the versions this repo\'s own tests drive', () => {
  for (const [path, entry] of Object.entries(lock().packages)) {
    if (path === '') continue;
    const name = packageName(path);
    const tested = readJson<{ version: string }>(join(repoModules, name, 'package.json')).version;
    assert.equal(entry.version, tested, `${name} is ${entry.version} in the kit and ${tested} in the tests`);
  }
});

test('each run installs the kit with npm ci from the shipped lockfile', () => {
  const bin = tempDir('fake-npm');
  const npm = join(bin, 'npm');
  writeFileSync(npm, ['#!/bin/sh', 'printf \'%s\\n\' "$@" > npm-args', '[ -f package-lock.json ] || { echo "no lockfile" >&2; exit 1; }', 'mkdir -p node_modules'].join('\n'));
  chmodSync(npm, 0o755);
  const scratch = tempDir('kit-install');
  const result = withPath(bin, () => installKit(scratch));
  assert.equal(result.ok, true, result.detail);
  const args = readFileSync(join(scratch, 'npm-args'), 'utf8').split('\n').filter(Boolean);
  assert.equal(args[0], 'ci', 'npm ci installs the locked tree and nothing else');
  assert.ok(args.includes('--ignore-scripts'), 'no package gets to run an install script');
  for (const file of ['package.json', 'package-lock.json']) assert.equal(readFileSync(join(scratch, file), 'utf8'), readFileSync(join(kitDir, file), 'utf8'), `${file} is the shipped one, byte for byte`);
  for (const script of ['scan.ts', 'browser-server.ts']) assert.ok(existsSync(join(scratch, 'kit', script)), `kit/${script} is copied in`);
  for (const [name, version] of Object.entries(manifest().dependencies ?? {})) assert.ok(result.detail.includes(`${name}@${version}`), `the detail names ${name}@${version}`);
});
