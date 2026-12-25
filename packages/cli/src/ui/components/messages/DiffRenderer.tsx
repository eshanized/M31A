import React, { useMemo } from 'react';
import { Box, Text, useIsScreenReaderEnabled } from 'ink';
import { colorizeCode, colorizeLine } from '../../utils/CodeColorizer.js';
import { MaxSizedBox } from '../shared/MaxSizedBox.js';
import { theme as semanticTheme } from '../../semantic-colors.js';
import type { Theme } from '../../themes/theme.js';
import { useSettings } from '../../contexts/SettingsContext.js';
import type { LoadedSettings } from '../../../config/settings.js';
import { getFileExtension } from '../../utils/fileUtils.js';
import { safeRepeat } from '../../utils/borderStyles.js';

export interface DiffLine {
  type: 'add' | 'del' | 'context' | 'hunk' | 'other';
  oldLine?: number;
  newLine?: number;
  content: string;
}

export function parseDiffWithLineNumbers(diffContent: string): DiffLine[] {
  const lines = diffContent.split(/\r?\n/);
  const result: DiffLine[] = [];
  let currentOldLine = 0;
  let currentNewLine = 0;
  let inHunk = false;
  const hunkHeaderRegex = /^@@ -(\d+),?\d* \+(\d+),?\d* @@/;

  for (const line of lines) {
    const hunkMatch = line.match(hunkHeaderRegex);
    if (hunkMatch) {
      currentOldLine = parseInt(hunkMatch[1], 10);
      currentNewLine = parseInt(hunkMatch[2], 10);
      inHunk = true;
      result.push({ type: 'hunk', content: line });
      // We need to adjust the starting point because the first line number applies to the *first* actual line change/context,
      // but we increment *before* pushing that line. So decrement here.
      currentOldLine--;
      currentNewLine--;
      continue;
    }
    if (!inHunk) {
      // Skip standard Git header lines more robustly
      if (line.startsWith('--- ')) {
        continue;
      }
      // If it's not a hunk or header, skip (or handle as 'other' if needed)
      continue;
    }
    if (line.startsWith('+')) {
      currentNewLine++; // Increment before pushing
      result.push({
        type: 'add',
        newLine: currentNewLine,
        content: line.substring(1),
      });
    } else if (line.startsWith('-')) {
      currentOldLine++; // Increment before pushing
      result.push({
        type: 'del',
        oldLine: currentOldLine,
        content: line.substring(1),
      });
    } else if (line.startsWith(' ')) {
      currentOldLine++; // Increment before pushing
      currentNewLine++;
      result.push({
        type: 'context',
        oldLine: currentOldLine,
        newLine: currentNewLine,
        content: line.substring(1),
      });
    } else if (line.startsWith('\\')) {
      // Handle "\ No newline at end of file"
      result.push({ type: 'other', content: line });
    }
  }
  return result;
}

export interface DiffHunkAnchor {
  hunkIndex: number;
  header: string;
  oldStart: number;
  newStart: number;
  addedCount: number;
  removedCount: number;
  lineIndex: number;
}

/**
 * Extracts navigable hunk anchors with added/removed counts from parsed diff lines.
 */
export function extractDiffHunkAnchors(
  parsedLines: readonly DiffLine[],
): DiffHunkAnchor[] {
  const anchors: DiffHunkAnchor[] = [];
  let current: DiffHunkAnchor | null = null;
  let hunkIndex = 0;

  parsedLines.forEach((line, idx) => {
    if (line.type === 'hunk') {
      const m = line.content.match(/^@@ -(\d+),?\d* \+(\d+),?\d* @@/);
      current = {
        hunkIndex: hunkIndex++,
        header: line.content,
        oldStart: m ? parseInt(m[1], 10) : 0,
        newStart: m ? parseInt(m[2], 10) : 0,
        addedCount: 0,
        removedCount: 0,
        lineIndex: idx,
      };
      anchors.push(current);
    } else if (current) {
      if (line.type === 'add') current.addedCount++;
      else if (line.type === 'del') current.removedCount++;
    }
  });

  return anchors;
}

export interface SplitDiffRow {
  type: 'row' | 'gap';
  oldLine?: number;
  newLine?: number;
  leftContent?: string;
  rightContent?: string;
  leftType?: 'del' | 'context' | 'empty';
  rightType?: 'add' | 'context' | 'empty';
}

/**
 * Pairs adjacent deletion and addition blocks side-by-side for wide split diff display.
 */
export function pairLinesForSplitView(
  parsedLines: readonly DiffLine[],
): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;
  let lastLineNumber: number | null = null;
  const MAX_CONTEXT_LINES_WITHOUT_GAP = 5;

  while (i < parsedLines.length) {
    const line = parsedLines[i];
    if (line.type === 'hunk' || line.type === 'other') {
      i++;
      continue;
    }

    const relevant =
      line.type === 'del' ? (line.oldLine ?? null) : (line.newLine ?? null);
    if (
      lastLineNumber !== null &&
      relevant !== null &&
      relevant > lastLineNumber + MAX_CONTEXT_LINES_WITHOUT_GAP + 1
    ) {
      rows.push({ type: 'gap' });
    }

    if (line.type === 'context') {
      lastLineNumber = line.newLine ?? lastLineNumber;
      rows.push({
        type: 'row',
        oldLine: line.oldLine,
        newLine: line.newLine,
        leftContent: line.content,
        rightContent: line.content,
        leftType: 'context',
        rightType: 'context',
      });
      i++;
      continue;
    }

    const dels: DiffLine[] = [];
    while (i < parsedLines.length && parsedLines[i].type === 'del') {
      lastLineNumber = parsedLines[i].oldLine ?? lastLineNumber;
      dels.push(parsedLines[i]);
      i++;
    }
    const adds: DiffLine[] = [];
    while (i < parsedLines.length && parsedLines[i].type === 'add') {
      lastLineNumber = parsedLines[i].newLine ?? lastLineNumber;
      adds.push(parsedLines[i]);
      i++;
    }

    const pairCount = Math.max(dels.length, adds.length);
    for (let p = 0; p < pairCount; p++) {
      const delLine = dels[p];
      const addLine = adds[p];
      rows.push({
        type: 'row',
        oldLine: delLine?.oldLine,
        newLine: addLine?.newLine,
        leftContent: delLine?.content ?? '',
        rightContent: addLine?.content ?? '',
        leftType: delLine ? 'del' : 'empty',
        rightType: addLine ? 'add' : 'empty',
      });
    }
  }

  return rows;
}

const SPLIT_DIFF_MIN_WIDTH = 120;

interface DiffRendererProps {
  diffContent: string;
  filename?: string;
  tabWidth?: number;
  availableTerminalHeight?: number;
  terminalWidth: number;
  theme?: Theme;
  disableColor?: boolean;
  paddingX?: number;
  disableTruncation?: boolean;
  layout?: 'auto' | 'unified' | 'split';
}

const DEFAULT_TAB_WIDTH = 4; // Spaces per tab for normalization

const DiffRendererInner: React.FC<DiffRendererProps> = ({
  diffContent,
  filename,
  tabWidth = DEFAULT_TAB_WIDTH,
  availableTerminalHeight,
  terminalWidth,
  theme,
  disableColor = false,
  paddingX = 0,
  disableTruncation = false,
  layout = 'auto',
}) => {
  const settings = useSettings();
  const safeTerminalWidth = Math.max(0, Math.floor(terminalWidth || 0));

  const screenReaderEnabled = useIsScreenReaderEnabled();

  const parsedLines = useMemo(() => {
    if (!diffContent || typeof diffContent !== 'string') {
      return [];
    }
    return parseDiffWithLineNumbers(diffContent);
  }, [diffContent]);

  const isNewFileResult = useMemo(() => isNewFile(parsedLines), [parsedLines]);

  const renderedOutput = useMemo(() => {
    if (!diffContent || typeof diffContent !== 'string') {
      return <Text color={semanticTheme.status.warning}>No diff content.</Text>;
    }

    if (parsedLines.length === 0) {
      return (
        <Box padding={1}>
          <Text color={semanticTheme.text.secondary}>No changes detected.</Text>
        </Box>
      );
    }
    if (screenReaderEnabled) {
      return (
        <Box flexDirection="column">
          {parsedLines.map((line, index) => (
            <Text key={index}>
              {line.type}: {line.content}
            </Text>
          ))}
        </Box>
      );
    }

    if (isNewFileResult) {
      // Extract only the added lines' content
      const addedContent = parsedLines
        .filter((line) => line.type === 'add')
        .map((line) => line.content)
        .join('\n');
      // Attempt to infer language from filename, default to plain text if no filename
      const fileExtension = getFileExtension(filename);
      const language = fileExtension
        ? getLanguageFromExtension(fileExtension)
        : null;
      return colorizeCode({
        code: addedContent,
        language,
        availableHeight: disableTruncation
          ? undefined
          : availableTerminalHeight,
        maxWidth: safeTerminalWidth,
        theme,
        settings,
        disableColor,
        paddingX,
        disableTruncation,
      });
    } else {
      const key = filename ? `diff-box-${filename}` : undefined;
      const useSplitLayout =
        layout === 'split' ||
        (layout === 'auto' && safeTerminalWidth > SPLIT_DIFF_MIN_WIDTH);

      return (
        <MaxSizedBox
          paddingX={paddingX}
          maxHeight={disableTruncation ? undefined : availableTerminalHeight}
          maxWidth={safeTerminalWidth}
          key={key}
        >
          {useSplitLayout
            ? renderSplitDiffLines({
                parsedLines,
                filename,
                tabWidth,
                terminalWidth: safeTerminalWidth,
                theme,
                disableColor,
              })
            : renderDiffLines({
                parsedLines,
                filename,
                tabWidth,
                terminalWidth: safeTerminalWidth,
                theme,
                disableColor,
              })}
        </MaxSizedBox>
      );
    }
  }, [
    diffContent,
    parsedLines,
    screenReaderEnabled,
    isNewFileResult,
    filename,
    availableTerminalHeight,
    safeTerminalWidth,
    theme,
    settings,
    tabWidth,
    disableColor,
    paddingX,
    disableTruncation,
    layout,
  ]);

  return renderedOutput;
};

export const DiffRenderer = React.memo(DiffRendererInner);

/**
 * Builds renderable diff line elements for scrollable/dense tool views.
 */
export function buildDiffRenderLines({
  diffContent,
  filename,
  tabWidth = DEFAULT_TAB_WIDTH,
  terminalWidth,
  settings,
  disableColor = false,
}: {
  diffContent: string;
  filename?: string;
  tabWidth?: number;
  terminalWidth: number;
  settings: LoadedSettings;
  disableColor?: boolean;
}): React.ReactNode[] {
  const parsedLines = parseDiffWithLineNumbers(diffContent);
  if (isNewFile(parsedLines)) {
    const addedContent = parsedLines
      .filter((line) => line.type === 'add')
      .map((line) => line.content)
      .join('\n');
    const fileExtension = getFileExtension(filename);
    const language = fileExtension
      ? getLanguageFromExtension(fileExtension)
      : null;
    return colorizeCode({
      code: addedContent,
      language,
      maxWidth: Math.max(0, Math.floor(terminalWidth || 0)),
      settings,
      disableColor,
      returnLines: true,
    });
  }
  return renderDiffLines({
    parsedLines,
    filename,
    tabWidth,
    terminalWidth,
    disableColor,
  });
}

export const isNewFile = (parsedLines: DiffLine[]): boolean => {
  if (parsedLines.length === 0) return false;
  return parsedLines.every(
    (line) =>
      line.type === 'add' ||
      line.type === 'hunk' ||
      line.type === 'other' ||
      line.content.startsWith('diff --git') ||
      line.content.startsWith('new file mode'),
  );
};

export interface RenderDiffLinesOptions {
  parsedLines: DiffLine[];
  filename?: string;
  tabWidth?: number;
  terminalWidth: number;
  theme?: Theme;
  disableColor?: boolean;
}

export const renderDiffLines = ({
  parsedLines,
  filename,
  tabWidth = DEFAULT_TAB_WIDTH,
  terminalWidth,
  theme,
  disableColor = false,
}: RenderDiffLinesOptions): React.ReactNode[] => {
  const activeSemanticTheme = theme?.semanticColors ?? semanticTheme;
  const safeTabWidth = Math.max(0, Math.floor(tabWidth || 0));
  const safeTerminalWidth = Math.max(0, Math.floor(terminalWidth || 0));

  // 1. Normalize whitespace (replace tabs with spaces) *before* further processing
  const normalizedLines = parsedLines.map((line) => ({
    ...line,
    content: line.content.replace(/\t/g, safeRepeat(' ', safeTabWidth)),
  }));

  // Filter out non-displayable lines (hunks, potentially 'other') using the normalized list
  const displayableLines = normalizedLines.filter(
    (l) => l.type !== 'hunk' && l.type !== 'other',
  );

  if (displayableLines.length === 0) {
    return [
      <Box key="no-changes" padding={1}>
        <Text color={activeSemanticTheme.text.secondary}>
          No changes detected.
        </Text>
      </Box>,
    ];
  }

  const maxLineNumber = Math.max(
    0,
    ...displayableLines.map((l) => l.oldLine ?? 0),
    ...displayableLines.map((l) => l.newLine ?? 0),
  );
  const gutterWidth = Math.max(1, maxLineNumber.toString().length);

  const fileExtension = getFileExtension(filename);
  const language = fileExtension
    ? getLanguageFromExtension(fileExtension)
    : null;

  // Calculate the minimum indentation across all displayable lines
  let baseIndentation = Infinity; // Start high to find the minimum
  for (const line of displayableLines) {
    // Only consider lines with actual content for indentation calculation
    if (line.content.trim() === '') continue;

    const firstCharIndex = line.content.search(/\S/); // Find index of first non-whitespace char
    const currentIndent = firstCharIndex === -1 ? 0 : firstCharIndex; // Indent is 0 if no non-whitespace found
    baseIndentation = Math.min(baseIndentation, currentIndent);
  }
  // If baseIndentation remained Infinity (e.g., no displayable lines with content), default to 0
  if (!isFinite(baseIndentation)) {
    baseIndentation = 0;
  }

  let lastLineNumber: number | null = null;
  const MAX_CONTEXT_LINES_WITHOUT_GAP = 5;

  const content = displayableLines.reduce<React.ReactNode[]>(
    (acc, line, index) => {
      // Determine the relevant line number for gap calculation based on type
      let relevantLineNumberForGapCalc: number | null = null;
      if (line.type === 'add' || line.type === 'context') {
        relevantLineNumberForGapCalc = line.newLine ?? null;
      } else if (line.type === 'del') {
        // For deletions, the gap is typically in relation to the original file's line numbering
        relevantLineNumberForGapCalc = line.oldLine ?? null;
      }

      if (
        lastLineNumber !== null &&
        relevantLineNumberForGapCalc !== null &&
        relevantLineNumberForGapCalc >
          lastLineNumber + MAX_CONTEXT_LINES_WITHOUT_GAP + 1
      ) {
        acc.push(
          <Box key={`gap-${index}`}>
            <Box
              borderStyle="double"
              borderLeft={false}
              borderRight={false}
              borderBottom={false}
              width={safeTerminalWidth > 0 ? safeTerminalWidth : undefined}
              borderColor={activeSemanticTheme.text.secondary}
            ></Box>
          </Box>,
        );
      }

      const lineKey = `diff-line-${index}`;
      let gutterNumStr = '';
      let prefixSymbol = ' ';

      switch (line.type) {
        case 'add':
          gutterNumStr = (line.newLine ?? '').toString();
          prefixSymbol = '+';
          lastLineNumber = line.newLine ?? null;
          break;
        case 'del':
          gutterNumStr = (line.oldLine ?? '').toString();
          prefixSymbol = '-';
          // For deletions, update lastLineNumber based on oldLine if it's advancing.
          // This helps manage gaps correctly if there are multiple consecutive deletions
          // or if a deletion is followed by a context line far away in the original file.
          if (line.oldLine !== undefined) {
            lastLineNumber = line.oldLine;
          }
          break;
        case 'context':
          gutterNumStr = (line.newLine ?? '').toString();
          prefixSymbol = ' ';
          lastLineNumber = line.newLine ?? null;
          break;
        default:
          return acc;
      }

      const displayContent = line.content.substring(baseIndentation);

      const backgroundColor = disableColor
        ? undefined
        : line.type === 'add'
          ? activeSemanticTheme.background.diff.added
          : line.type === 'del'
            ? activeSemanticTheme.background.diff.removed
            : undefined;

      const gutterColor = disableColor
        ? undefined
        : activeSemanticTheme.text.secondary;

      const symbolColor = disableColor
        ? undefined
        : line.type === 'add'
          ? activeSemanticTheme.status.success
          : line.type === 'del'
            ? activeSemanticTheme.status.error
            : undefined;

      acc.push(
        <Box key={lineKey} flexDirection="row">
          <Box
            width={gutterWidth + 1}
            paddingRight={1}
            flexShrink={0}
            backgroundColor={backgroundColor}
            justifyContent="flex-end"
          >
            <Text color={gutterColor}>{gutterNumStr}</Text>
          </Box>
          {line.type === 'context' ? (
            <>
              <Text>{prefixSymbol} </Text>
              <Text wrap="wrap">
                {colorizeLine(displayContent, language, theme, disableColor)}
              </Text>
            </>
          ) : (
            <Text backgroundColor={backgroundColor} wrap="wrap">
              <Text color={symbolColor}>{prefixSymbol}</Text>{' '}
              {colorizeLine(displayContent, language, theme, disableColor)}
            </Text>
          )}
        </Box>,
      );
      return acc;
    },
    [],
  );

  return content;
};

/**
 * Renders paired diff lines side-by-side for wide terminal layouts (`> 120` columns).
 */
export const renderSplitDiffLines = ({
  parsedLines,
  filename,
  tabWidth = DEFAULT_TAB_WIDTH,
  terminalWidth,
  theme,
  disableColor = false,
}: RenderDiffLinesOptions): React.ReactNode[] => {
  const activeSemanticTheme = theme?.semanticColors ?? semanticTheme;
  const safeTabWidth = Math.max(0, Math.floor(tabWidth || 0));
  const safeTerminalWidth = Math.max(20, Math.floor(terminalWidth || 0));
  const normalizedLines = parsedLines.map((line) => ({
    ...line,
    content: line.content.replace(/\t/g, safeRepeat(' ', safeTabWidth)),
  }));
  const rows = pairLinesForSplitView(normalizedLines);
  if (rows.length === 0) {
    return [
      <Box key="no-changes-split" padding={1}>
        <Text color={activeSemanticTheme.text.secondary}>
          No changes detected.
        </Text>
      </Box>,
    ];
  }

  const maxLineNumber = Math.max(
    0,
    ...rows.map((r) => r.oldLine ?? 0),
    ...rows.map((r) => r.newLine ?? 0),
  );
  const gutterWidth = Math.max(1, maxLineNumber.toString().length);
  const colWidth = Math.max(8, Math.floor((safeTerminalWidth - 3) / 2));
  const codeWidth = Math.max(1, colWidth - gutterWidth - 4);
  const fileExtension = getFileExtension(filename);
  const language = fileExtension
    ? getLanguageFromExtension(fileExtension)
    : null;

  return rows.map((row, idx) => {
    if (row.type === 'gap') {
      return (
        <Box key={`split-gap-${idx}`}>
          <Box
            borderStyle="double"
            borderLeft={false}
            borderRight={false}
            borderBottom={false}
            width={safeTerminalWidth}
            borderColor={activeSemanticTheme.text.secondary}
          />
        </Box>
      );
    }

    const leftBg = disableColor
      ? undefined
      : row.leftType === 'del'
        ? activeSemanticTheme.background.diff.removed
        : undefined;
    const rightBg = disableColor
      ? undefined
      : row.rightType === 'add'
        ? activeSemanticTheme.background.diff.added
        : undefined;
    const leftSymbol = row.leftType === 'del' ? '-' : ' ';
    const rightSymbol = row.rightType === 'add' ? '+' : ' ';
    const leftText = (row.leftContent ?? '').slice(0, codeWidth);
    const rightText = (row.rightContent ?? '').slice(0, codeWidth);

    return (
      <Box
        key={`split-row-${idx}`}
        flexDirection="row"
        width={safeTerminalWidth}
      >
        <Box width={colWidth} flexDirection="row" backgroundColor={leftBg}>
          <Box
            width={gutterWidth + 1}
            paddingRight={1}
            justifyContent="flex-end"
          >
            <Text
              color={
                disableColor ? undefined : activeSemanticTheme.text.secondary
              }
            >
              {row.oldLine ?? ''}
            </Text>
          </Box>
          <Text
            color={
              disableColor
                ? undefined
                : row.leftType === 'del'
                  ? activeSemanticTheme.status.error
                  : undefined
            }
          >
            {leftSymbol}{' '}
          </Text>
          <Text wrap="truncate">
            {colorizeLine(leftText, language, theme, disableColor)}
          </Text>
        </Box>
        <Text color={activeSemanticTheme.text.secondary}> │ </Text>
        <Box width={colWidth} flexDirection="row" backgroundColor={rightBg}>
          <Box
            width={gutterWidth + 1}
            paddingRight={1}
            justifyContent="flex-end"
          >
            <Text
              color={
                disableColor ? undefined : activeSemanticTheme.text.secondary
              }
            >
              {row.newLine ?? ''}
            </Text>
          </Box>
          <Text
            color={
              disableColor
                ? undefined
                : row.rightType === 'add'
                  ? activeSemanticTheme.status.success
                  : undefined
            }
          >
            {rightSymbol}{' '}
          </Text>
          <Text wrap="truncate">
            {colorizeLine(rightText, language, theme, disableColor)}
          </Text>
        </Box>
      </Box>
    );
  });
};

const getLanguageFromExtension = (extension: string): string | null => {
  const languageMap: { [key: string]: string } = {
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    mts: 'typescript',
    cts: 'typescript',
    py: 'python',
    json: 'json',
    css: 'css',
    html: 'html',
    xml: 'xml',
    svg: 'xml',
    vue: 'xml',
    svelte: 'xml',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'ini',
    ini: 'ini',
    conf: 'ini',
    sql: 'sql',
    go: 'go',
    rs: 'rust',
    kt: 'kotlin',
    swift: 'swift',
    cs: 'csharp',
    php: 'php',
    txt: 'plaintext',
    java: 'java',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    rb: 'ruby',
  };
  return languageMap[extension] || null; // Return null if extension not found
};
