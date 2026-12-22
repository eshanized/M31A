/**
 * Expands environment variables in a string using the provided environment record.
 *
 * Supports POSIX/Bash syntax ($VAR, ${VAR}).
 * Note: Windows syntax (%VAR%) is only expanded on Windows.
 *
 * @param str - The string containing environment variable placeholders.
 * @param env - A record of environment variable names and their values.
 * @returns The string with environment variables expanded. Missing variables resolve to an empty string.
 */
export function expandEnvVars(
  str: string,
  env: Record<string, string | undefined>,
): string {
  if (!str) return str;

  // 1. Pre-process Windows-style variables (%VAR%) on Windows only, to limit
  // the blast radius and avoid conflicts with literal % characters elsewhere.
  const isWindows = process.platform === 'win32';
  const processedStr = isWindows
    ? str.replace(/%(\w+)%/g, (_, name) => env[name] ?? '')
    : str;

  // 2. Expand POSIX/Bash syntax ($VAR and ${VAR}).
  return processedStr.replace(
    /\$\{(\w+)\}|\$(\w+)/g,
    (_, braced: string | undefined, plain: string | undefined) =>
      env[braced ?? plain ?? ''] ?? '',
  );
}
