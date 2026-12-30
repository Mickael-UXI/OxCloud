import { detectProject } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

const manifest = (value: object) => JSON.stringify(value);

describe('detectProject', () => {
  it('prefers a Dockerfile that the repository already has', () => {
    const result = detectProject(['Dockerfile', 'package.json'], manifest({}), 'api');
    expect(result.runtime).toBe('dockerfile');
    expect(result.startCommand).toBeNull();
    expect(result.packageManager).toBeNull();
  });

  it('reads the package manager from the lockfile and the commands from the scripts', () => {
    const result = detectProject(
      ['package.json', 'pnpm-lock.yaml'],
      manifest({ scripts: { build: 'tsc', start: 'node dist/server.js' } }),
      'api',
    );
    expect(result).toMatchObject({
      runtime: 'node',
      packageManager: 'pnpm',
      buildCommand: 'npm run build',
      startCommand: 'node dist/server.js',
    });
  });

  it('runs a start script through npm when it needs the local binaries', () => {
    const result = detectProject(
      ['package.json', 'yarn.lock'],
      manifest({ scripts: { start: 'next start -p $PORT' } }),
      'api',
    );
    expect(result).toMatchObject({ packageManager: 'yarn', startCommand: 'npm start', buildCommand: null });
  });

  it('falls back to the entry file when there is no start script', () => {
    const result = detectProject(['package.json', 'index.js'], manifest({ main: 'index.js' }), 'bot');
    expect(result).toMatchObject({ runtime: 'node', packageManager: 'npm', startCommand: 'node index.js' });
  });

  it('recognises a Python bot', () => {
    const result = detectProject(['bot.py', 'requirements.txt'], null, 'bot');
    expect(result).toMatchObject({
      runtime: 'python',
      packageManager: 'pip',
      startCommand: 'python -u bot.py',
    });
  });

  it('serves a plain site as it is', () => {
    const result = detectProject(['index.html', 'styles.css'], null, 'site');
    expect(result).toMatchObject({ runtime: 'static', buildCommand: null, outputDir: null });
  });

  it('builds a site that has a build script', () => {
    const result = detectProject(
      ['package.json', 'package-lock.json', 'index.html'],
      manifest({ scripts: { build: 'vite build' } }),
      'site',
    );
    expect(result).toMatchObject({
      runtime: 'static',
      packageManager: 'npm',
      buildCommand: 'npm run build',
      outputDir: 'dist',
    });
  });

  it('says it does not know instead of guessing', () => {
    expect(detectProject(['README.md'], null, 'api').runtime).toBeNull();
    expect(detectProject(['package.json'], 'isto não é json', 'api').startCommand).toBeNull();
  });
});
