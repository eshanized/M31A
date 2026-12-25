/* eslint-env node */

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Canonical build for the native Windows sandbox helper (issue #226).
 *
 * Compiles M31aSandbox.cs to M31aSandbox.exe in the source tree (and copies
 * it into dist/ when a dist build already exists; scripts/build_package.js
 * also propagates src -> dist via scripts/copy_files.js).
 *
 * Compiler selection:
 * 1. csc.exe from the .NET Framework (Windows hosts) - tiny, in-box runtime.
 * 2. `dotnet publish` (any host, win-x64 self-contained single file) - used
 *    to cross-compile the Windows helper from Linux/macOS release jobs so
 *    the cross-platform npm bundle always contains it.
 *
 * This script fails hard (exit 1) when no compiler works: a missing helper
 * must surface at package time, not on a user's first sandboxed command.
 * Callers that do not need the helper on this host must simply not run it
 * (scripts/build_package.js only invokes it on win32).
 */

const windowsDir = path.resolve(__dirname, '../src/sandbox/windows');
const sourcePath = path.join(windowsDir, 'M31aSandbox.cs');
const srcHelperPath = path.join(windowsDir, 'M31aSandbox.exe');
const distHelperPath = path.resolve(
  __dirname,
  '../dist/src/sandbox/windows/M31aSandbox.exe',
);

function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}

function findCsc() {
  if (os.platform() !== 'win32') {
    return undefined;
  }
  const systemRoot = process.env['SystemRoot'] || 'C:\\Windows';
  const candidates = [
    path.join(
      systemRoot,
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    ),
    path.join(
      systemRoot,
      'Microsoft.NET',
      'Framework',
      'v4.0.30319',
      'csc.exe',
    ),
    path.join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.8', 'csc.exe'),
    path.join(systemRoot, 'Microsoft.NET', 'Framework', 'v4.8', 'csc.exe'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  const where = spawnSync('where', ['csc.exe'], { encoding: 'utf8' });
  if (where.status === 0 && where.stdout?.trim()) {
    return 'csc.exe';
  }
  return undefined;
}

function compileWithCsc(csc) {
  console.log(`Compiling Windows sandbox helper with ${csc}...`);
  const result = spawnSync(
    csc,
    [`/out:${srcHelperPath}`, '/optimize', sourcePath],
    {
      stdio: 'inherit',
    },
  );
  return result.status === 0 && existsSync(srcHelperPath);
}

function compileWithDotnet() {
  const version = spawnSync('dotnet', ['--version'], { encoding: 'utf8' });
  if (version.status !== 0) {
    return false;
  }
  const buildDir = mkdtempSync(path.join(os.tmpdir(), 'm31a-sandbox-build-'));
  try {
    copyFileSync(sourcePath, path.join(buildDir, 'M31aSandbox.cs'));
    // Same project shape as the Windows CI job (.github/workflows/ci.yml):
    // net8.0-windows, single-file, self-contained, AccessControl package for
    // the System.Security.AccessControl APIs the helper uses.
    writeFileSync(
      path.join(buildDir, 'M31aSandbox.csproj'),
      [
        '<Project Sdk="Microsoft.NET.Sdk">',
        '  <PropertyGroup>',
        '    <OutputType>Exe</OutputType>',
        '    <TargetFramework>net8.0-windows</TargetFramework>',
        '    <EnableDefaultCompileItems>false</EnableDefaultCompileItems>',
        '    <EnableWindowsTargeting>true</EnableWindowsTargeting>',
        '    <UseAppHost>true</UseAppHost>',
        '    <Nullable>disable</Nullable>',
        '    <ImplicitUsings>disable</ImplicitUsings>',
        '  </PropertyGroup>',
        '  <ItemGroup>',
        '    <Compile Include="M31aSandbox.cs" />',
        '    <PackageReference Include="System.IO.FileSystem.AccessControl" Version="5.0.0" />',
        '  </ItemGroup>',
        '</Project>',
        '',
      ].join('\n'),
    );
    console.log(
      'Compiling Windows sandbox helper with dotnet publish (win-x64, self-contained)...',
    );
    const publishDir = path.join(buildDir, 'publish');
    const result = spawnSync(
      'dotnet',
      [
        'publish',
        'M31aSandbox.csproj',
        '--configuration',
        'Release',
        '--runtime',
        'win-x64',
        '--self-contained',
        'true',
        '-p:PublishSingleFile=true',
        '--output',
        publishDir,
      ],
      { stdio: 'inherit', cwd: buildDir },
    );
    if (result.status !== 0) {
      return false;
    }
    const published = path.join(publishDir, 'M31aSandbox.exe');
    if (!existsSync(published)) {
      return false;
    }
    copyFileSync(published, srcHelperPath);
    return true;
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }
}

function compileWindowsSandbox() {
  if (!existsSync(sourcePath)) {
    fail(`Sandbox source not found at ${sourcePath}`);
  }
  mkdirSync(path.dirname(srcHelperPath), { recursive: true });

  let compiled = false;
  const csc = findCsc();
  if (csc) {
    compiled = compileWithCsc(csc);
  }
  if (!compiled) {
    compiled = compileWithDotnet();
  }
  if (!compiled) {
    fail(
      'Failed to compile Windows sandbox helper (M31aSandbox.cs): no working ' +
        'csc.exe (.NET Framework, Windows) or dotnet SDK (win-x64 publish) found. ' +
        'Install the .NET SDK or build on Windows (issue #226).',
    );
  }

  const { size } = statSync(srcHelperPath);
  if (size === 0) {
    fail(`Compiled sandbox helper at ${srcHelperPath} is empty.`);
  }

  // Copy into dist when a dist build already exists (scripts/copy_files.js
  // in the core build also propagates src -> dist/src).
  const distDir = path.resolve(__dirname, '../dist');
  if (existsSync(distDir)) {
    mkdirSync(path.dirname(distHelperPath), { recursive: true });
    copyFileSync(srcHelperPath, distHelperPath);
    console.log('Copied M31aSandbox.exe to dist');
  }
  console.log(`Successfully compiled M31aSandbox.exe (${size} bytes)`);
}

compileWindowsSandbox();
