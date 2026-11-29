import { getLanguageFromFilePath } from '../utils/language-detection.js';

export function getProgrammingLanguage(
  args: Record<string, unknown>,
): string | undefined {
  const filePath = args['file_path'] || args['path'] || args['absolute_path'];
  if (typeof filePath === 'string') {
    return getLanguageFromFilePath(filePath);
  }
  return undefined;
}
