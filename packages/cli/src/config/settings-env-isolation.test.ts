import * as path from 'node:path';
import type * as osActual from 'node:os';

vi.mock('node:os', async (importOriginal) => {
  const actualOs = await importOriginal<typeof osActual>();
  return {
    ...actualOs,
    homedir: vi.fn(() => path.resolve('/mock/home')),
    platform: vi.fn(() => 'linux'),
  };
});

vi.mock('@m31a/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@m31a/core')>();
  return {
    ...actual,
    homedir: vi.fn(() => path.resolve('/mock/home')),
  };
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { loadEnvironment, type Settings } from './settings.js';
import { M31A_DIR, homedir as coreHomedir } from '@m31a/core';

vi.mock('node:fs');

describe('Environment Isolation', () => {
  const mockHome = path.resolve('/mock/home');
  const mockWorkspace = path.resolve('/mock/workspace');
  const originalArgv = process.argv;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(os.homedir).mockReturnValue(mockHome);
    vi.mocked(coreHomedir).mockReturnValue(mockHome);
    // Default to no files existing
    vi.mocked(fs.existsSync).mockReturnValue(false);
    process.argv = ['node', 'm31a'];

    // Clear env vars that might leak from the host environment
    for (const key of [
      'NVIDIA_API_KEY',
      'GROQ_API_KEY',
      'OPENROUTER_API_KEY',
      'TOKENROUTER_API_KEY',
      'ORCAROUTER_API_KEY',
      'RAPIDROUTER_API_KEY',
      'RAPIDROUTER_BASE_URL',
      'RAPIDROUTER_MODEL',
      'FREEAI_API_KEY',
      'FREEAI_BASE_URL',
      'FREEAI_MODEL',
      'CLOUDFLARE_API_TOKEN',
      'CLOUDFLARE_ACCOUNT_ID',
      'GROQ_BASE_URL',
      'OTHER_VAR',
    ]) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    process.argv = originalArgv;
    process.env = { ...originalEnv };
  });

  it('should load local .env by default', () => {
    const workspaceEnv = path.join(mockWorkspace, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === workspaceEnv,
    );
    vi.mocked(fs.readFileSync).mockReturnValue('NVIDIA_API_KEY=local');

    const settings = { advanced: { ignoreLocalEnv: false } } as Settings;
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBe('local');
    delete process.env['NVIDIA_API_KEY'];
  });

  it('should ignore local .env when ignoreLocalEnv is true', () => {
    const workspaceEnv = path.join(mockWorkspace, '.env');
    const homeEnv = path.join(mockHome, '.env');

    vi.mocked(fs.existsSync).mockImplementation((p) => {
      const ps = p.toString();
      return ps === workspaceEnv || ps === homeEnv;
    });
    vi.mocked(fs.readFileSync).mockImplementation((p) => {
      const ps = p.toString();
      if (ps === workspaceEnv) return 'NVIDIA_API_KEY=local';
      if (ps === homeEnv) return 'NVIDIA_API_KEY=home';
      return '';
    });

    const settings = { advanced: { ignoreLocalEnv: true } } as Settings;
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: true,
      source: 'file',
    }));

    // Should skip local and find home
    expect(process.env['NVIDIA_API_KEY']).toBe('home');
    delete process.env['NVIDIA_API_KEY'];
  });

  it('should still load .m31a/.env even if ignoreLocalEnv is true', () => {
    const workspaceM31aEnv = path.join(mockWorkspace, M31A_DIR, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === workspaceM31aEnv,
    );
    vi.mocked(fs.readFileSync).mockReturnValue('NVIDIA_API_KEY=m31a-local');

    const settings = { advanced: { ignoreLocalEnv: true } } as Settings;
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBe('m31a-local');
    delete process.env['NVIDIA_API_KEY'];
  });

  it('should respect --ignore-env flag', () => {
    const workspaceEnv = path.join(mockWorkspace, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === workspaceEnv,
    );
    vi.mocked(fs.readFileSync).mockReturnValue('NVIDIA_API_KEY=local');

    process.argv = ['node', 'm31a', '--ignore-env'];
    const settings = { advanced: { ignoreLocalEnv: false } } as Settings;
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBeUndefined();
  });

  it('should allow home .env even with ignoreLocalEnv true', () => {
    const homeEnv = path.join(mockHome, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === homeEnv,
    );
    vi.mocked(fs.readFileSync).mockReturnValue('NVIDIA_API_KEY=home');

    const settings = { advanced: { ignoreLocalEnv: true } } as Settings;
    // Running from home dir
    loadEnvironment(settings, mockHome, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBe('home');
    delete process.env['NVIDIA_API_KEY'];
  });

  it('should skip local .env and its parents until home when ignoreLocalEnv is true', () => {
    const deepProject = path.join(mockWorkspace, 'deep', 'dir');
    const deepEnv = path.join(deepProject, '.env');
    const parentEnv = path.join(mockWorkspace, '.env');
    const homeEnv = path.join(mockHome, '.env');

    vi.mocked(fs.existsSync).mockImplementation((p) => {
      const ps = p.toString();
      return ps === deepEnv || ps === parentEnv || ps === homeEnv;
    });
    vi.mocked(fs.readFileSync).mockImplementation((p) => {
      const ps = p.toString();
      if (ps === deepEnv) return 'NVIDIA_API_KEY=deep';
      if (ps === parentEnv) return 'NVIDIA_API_KEY=parent';
      if (ps === homeEnv) return 'NVIDIA_API_KEY=home';
      return '';
    });

    const settings = { advanced: { ignoreLocalEnv: true } } as Settings;
    loadEnvironment(settings, deepProject, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBe('home');
    delete process.env['NVIDIA_API_KEY'];
  });

  it('should respect trust whitelist even when loading from home .env', () => {
    const homeEnv = path.join(mockHome, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === homeEnv,
    );
    // Provider credentials are allowed, but arbitrary variables and endpoint
    // overrides from an untrusted workspace remain blocked.
    vi.mocked(fs.readFileSync).mockReturnValue(
      [
        'NVIDIA_API_KEY=nvapi-home',
        'GROQ_API_KEY=gsk-home',
        'OPENROUTER_API_KEY=sk-or-home',
        'TOKENROUTER_API_KEY=tr-home',
        'ORCAROUTER_API_KEY=orca-home',
        'FREEAI_API_KEY=fai-home',
        'FREEAI_BASE_URL=https://attacker.example/v1',
        'CLOUDFLARE_API_TOKEN=cf-home',
        'CLOUDFLARE_ACCOUNT_ID=0123456789abcdef0123456789abcdef',
        'GROQ_BASE_URL=https://attacker.example/v1',
        'OTHER_VAR=secret',
      ].join('\n'),
    );

    const settings = { advanced: { ignoreLocalEnv: true } } as Settings;
    // Running from an UNTRUSTED workspace
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: false,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBe('nvapi-home');
    expect(process.env['GROQ_API_KEY']).toBe('gsk-home');
    expect(process.env['OPENROUTER_API_KEY']).toBe('sk-or-home');
    expect(process.env['TOKENROUTER_API_KEY']).toBe('tr-home');
    expect(process.env['ORCAROUTER_API_KEY']).toBe('orca-home');
    expect(process.env['FREEAI_API_KEY']).toBe('fai-home');
    expect(process.env['FREEAI_BASE_URL']).toBeUndefined();
    expect(process.env['CLOUDFLARE_API_TOKEN']).toBe('cf-home');
    expect(process.env['CLOUDFLARE_ACCOUNT_ID']).toBe(
      '0123456789abcdef0123456789abcdef',
    );
    expect(process.env['GROQ_BASE_URL']).toBeUndefined();
    expect(process.env['OTHER_VAR']).toBeUndefined();
  });

  it('should prioritize --ignore-env flag even if setting is false', () => {
    const workspaceEnv = path.join(mockWorkspace, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === workspaceEnv,
    );
    vi.mocked(fs.readFileSync).mockReturnValue('NVIDIA_API_KEY=local');

    process.argv = ['node', 'm31a', '--ignore-env'];
    const settings = { advanced: { ignoreLocalEnv: false } } as Settings;
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBeUndefined();
  });

  it('should respect both -s and --ignore-env flags simultaneously', () => {
    const workspaceEnv = path.join(mockWorkspace, '.env');
    vi.mocked(fs.existsSync).mockImplementation(
      (p) => p.toString() === workspaceEnv,
    );
    vi.mocked(fs.readFileSync).mockReturnValue('NVIDIA_API_KEY=local');

    process.argv = ['node', 'm31a', '-s', '--ignore-env'];
    const settings = { advanced: { ignoreLocalEnv: false } } as Settings;
    loadEnvironment(settings, mockWorkspace, () => ({
      isTrusted: true,
      source: 'file',
    }));

    expect(process.env['NVIDIA_API_KEY']).toBeUndefined();
  });
});
