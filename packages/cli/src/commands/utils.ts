import { runExitCleanup } from '../utils/cleanup.js';

export async function exitCli(
  exitCode = typeof process.exitCode === 'number' ? process.exitCode : 0,
) {
  await runExitCleanup();
  process.exit(exitCode);
}

/** Extracts string positional arguments from yargs argv values. */
export function readStringArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return typeof value === 'string' ? [value] : [];
}

/** Reads an optional string flag from a yargs parsed argv record. */
export function readStringOption(
  argv: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = argv[key];
  return typeof val === 'string' ? val : undefined;
}

/** Reads an optional numeric flag from a yargs parsed argv record. */
export function readNumberOption(
  argv: Record<string, unknown>,
  key: string,
): number | undefined {
  const val = argv[key];
  return typeof val === 'number' && !Number.isNaN(val) ? val : undefined;
}
