/**
 * Shared configuration, validation, commit-message formatting, and prompt
 * policy helpers for M31A AI contribution attribution.
 *
 * This policy only governs public commits created through the user-facing Git
 * workflow. It never modifies the user's Git config, author/committer identity,
 * signing settings, hooks, or the internal shadow Git checkpoint repository.
 */

export const DEFAULT_GIT_ATTRIBUTION_ENABLED = true;
export const DEFAULT_GIT_ATTRIBUTION_NAME = 'M31A';
export const DEFAULT_GIT_ATTRIBUTION_EMAIL =
  '373349270+m31a-code[bot]@users.noreply.github.com';

export interface GitAttributionConfigInput {
  enabled?: boolean;
  name?: string;
  email?: string;
}

export interface GitAttributionConfig {
  enabled: boolean;
  name: string;
  email?: string;
}

export interface GitAttributionEligibility {
  /** Whether M31A authored or materially modified the changes being committed. */
  m31aAuthored?: boolean;
  /** Whether the user explicitly opted out of AI attribution for this commit. */
  userOptOut?: boolean;
  /** Whether repository instructions explicitly prohibit AI attribution. */
  repoOptOut?: boolean;
}

// Conservative single-line email validation matching `local@domain.tld` and
// rejecting angle brackets, whitespace, and control characters to avoid
// malformed or injected Git trailers.
const DISALLOWED_EMAIL_CHARS = /[\s<>@\p{Cc}]/u;
const CONTROL_CHAR_PATTERN = /\p{Cc}/u;
const TRAILER_LINE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*:\s+\S/;
const CO_AUTHOR_LINE_PATTERN = /^Co-Authored-By:\s*(.+?)(?:\s*<([^>]*)>)?\s*$/i;
const GENERATED_WITH_LINE_PATTERN = /^🤖\s*Generated with\s+(.+?)\s*$/i;

/**
 * Validates that a candidate co-author email is a safe, well-formed single-line
 * email address suitable for a Git `Co-Authored-By` trailer.
 */
export function isValidGitEmail(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 254) {
    return false;
  }
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) {
    return false;
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (
    !local ||
    !domain ||
    DISALLOWED_EMAIL_CHARS.test(local) ||
    DISALLOWED_EMAIL_CHARS.test(domain)
  ) {
    return false;
  }
  const dotIndex = domain.indexOf('.');
  if (dotIndex <= 0 || domain.endsWith('.') || domain.includes('..')) {
    return false;
  }
  return true;
}

function sanitizeDisplayName(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_GIT_ATTRIBUTION_NAME;
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.includes('<') ||
    trimmed.includes('>') ||
    CONTROL_CHAR_PATTERN.test(trimmed)
  ) {
    return DEFAULT_GIT_ATTRIBUTION_NAME;
  }
  return trimmed;
}

/**
 * Normalizes untrusted or partial attribution settings into a validated config.
 * Never fabricates a co-author email or reuses shadow repository defaults.
 */
export function normalizeGitAttributionConfig(
  raw?: GitAttributionConfigInput,
): GitAttributionConfig {
  const enabled =
    typeof raw?.enabled === 'boolean'
      ? raw.enabled
      : DEFAULT_GIT_ATTRIBUTION_ENABLED;
  const name = sanitizeDisplayName(raw?.name);
  let email: string | undefined;
  if (raw?.email === undefined) {
    email = DEFAULT_GIT_ATTRIBUTION_EMAIL;
  } else if (typeof raw.email === 'string') {
    const trimmedEmail = raw.email.trim();
    email =
      trimmedEmail && isValidGitEmail(trimmedEmail) ? trimmedEmail : undefined;
  }

  return {
    enabled,
    name,
    ...(email ? { email } : {}),
  };
}

/**
 * Builds the generated-by footer line for commit messages.
 */
export function formatGitGeneratedByFooter(
  name: string = DEFAULT_GIT_ATTRIBUTION_NAME,
): string {
  return `🤖 Generated with ${sanitizeDisplayName(name)}`;
}

/**
 * Builds a `Co-Authored-By` Git trailer for a validated email address.
 */
export function formatGitCoAuthorTrailer(name: string, email: string): string {
  const safeName = sanitizeDisplayName(name);
  const trimmedEmail = email.trim();
  if (!isValidGitEmail(trimmedEmail)) {
    throw new Error(`Invalid git attribution email: "${email}"`);
  }
  return `Co-Authored-By: ${safeName} <${trimmedEmail}>`;
}

function isTrailerParagraph(paragraph: string): boolean {
  const lines = paragraph.split('\n').filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return false;
  }
  return lines.every((line) => TRAILER_LINE_PATTERN.test(line));
}

function matchesGeneratedFooter(line: string, name: string): boolean {
  const match = line.trim().match(GENERATED_WITH_LINE_PATTERN);
  if (!match) {
    return false;
  }
  const existingName = match[1].trim().toLowerCase();
  return (
    existingName === name.toLowerCase() ||
    existingName === DEFAULT_GIT_ATTRIBUTION_NAME.toLowerCase()
  );
}

function matchesCoAuthorIdentity(
  line: string,
  name: string,
  email: string,
): boolean {
  const match = line.trim().match(CO_AUTHOR_LINE_PATTERN);
  if (!match) {
    return false;
  }
  const existingName = match[1].trim().toLowerCase();
  const existingEmail = match[2]?.trim().toLowerCase();
  if (existingEmail && existingEmail === email.toLowerCase()) {
    return true;
  }
  if (
    existingName === name.toLowerCase() ||
    existingName === DEFAULT_GIT_ATTRIBUTION_NAME.toLowerCase()
  ) {
    return true;
  }
  return false;
}

/**
 * Appends M31A attribution footer and optional `Co-Authored-By` trailer to a
 * commit message when enabled and eligible.
 *
 * - Preserves the commit subject, body, and any unrelated trailers.
 * - Prevents duplicate generated-by footers and matching co-author trailers.
 * - Omits `Co-Authored-By` when no valid co-author email is configured.
 * - Separates the non-trailer generated-by line from the trailer paragraph with
 *   a blank line so `git log --format='%(trailers)'` and `git interpret-trailers`
 *   continue to parse all trailers reliably.
 */
export function formatCommitMessageWithAttribution(
  message: string,
  attribution?: GitAttributionConfigInput,
  eligibility: GitAttributionEligibility = {},
): string {
  const config = normalizeGitAttributionConfig(attribution);
  if (
    !config.enabled ||
    eligibility.m31aAuthored === false ||
    eligibility.userOptOut === true ||
    eligibility.repoOptOut === true
  ) {
    return message;
  }

  const normalized = message.replace(/\r\n/g, '\n').trimEnd();
  if (!normalized.trim()) {
    return message;
  }

  const allLines = normalized.split('\n');
  const hasGeneratedFooter = allLines.some((line) =>
    matchesGeneratedFooter(line, config.name),
  );
  const hasCoAuthorTrailer = config.email
    ? allLines.some((line) =>
        matchesCoAuthorIdentity(line, config.name, config.email!),
      )
    : true;

  if (hasGeneratedFooter && hasCoAuthorTrailer) {
    return normalized;
  }

  const footerLine = formatGitGeneratedByFooter(config.name);
  const coAuthorLine = config.email
    ? formatGitCoAuthorTrailer(config.name, config.email)
    : undefined;

  const paragraphs = normalized.split(/\n{2,}/);
  const lastParagraph = paragraphs[paragraphs.length - 1];
  const hasTrailerParagraph =
    paragraphs.length > 1 && isTrailerParagraph(lastParagraph);

  if (hasTrailerParagraph) {
    const bodyParagraphs = paragraphs.slice(0, -1);
    const trailerLines = lastParagraph.split('\n');

    if (!hasGeneratedFooter) {
      bodyParagraphs.push(footerLine);
    }
    if (coAuthorLine && !hasCoAuthorTrailer) {
      trailerLines.push(coAuthorLine);
    }

    return [...bodyParagraphs, trailerLines.join('\n')].join('\n\n');
  }

  const additions: string[] = [];
  if (!hasGeneratedFooter) {
    additions.push(footerLine);
  }
  if (coAuthorLine && !hasCoAuthorTrailer) {
    additions.push(coAuthorLine);
  }

  return `${normalized}\n\n${additions.join('\n\n')}`;
}

/**
 * Renders the single authoritative Git contribution attribution policy for
 * inclusion in the system prompt when operating inside a Git repository.
 */
export function renderGitAttributionPolicy(
  attribution?: GitAttributionConfigInput,
): string {
  const config = normalizeGitAttributionConfig(attribution);

  if (!config.enabled) {
    return `
- **AI Contribution Attribution (Disabled):**
  - Do **NOT** add \`${formatGitGeneratedByFooter(config.name)}\` footers or M31A \`Co-Authored-By\` trailers to commit messages.
  - Preserve the user's Git \`user.name\`, \`user.email\`, author/committer identity, signing configuration, and hooks.`.trim();
  }

  const footerLine = formatGitGeneratedByFooter(config.name);
  const coAuthorGuidance = config.email
    ? `  - Include the trailer \`${formatGitCoAuthorTrailer(config.name, config.email)}\` in the commit's final trailer paragraph (separated from the \`${footerLine}\` line by a blank line so Git's trailer parser preserves all trailers).`
    : `  - Do **NOT** include a \`Co-Authored-By\` trailer because no valid \`git.attribution.email\` is configured. Never invent, guess, or reuse an internal/shadow Git email address.`;

  return `
- **AI Contribution Attribution:**
  - Add attribution **only** when M31A authored or materially modified the changes being committed. Do **NOT** attribute commits when M31A only read files, reviewed code, explained an implementation, suggested changes without implementing them, or investigated without modifying the committed changes.
  - Do **NOT** claim authorship of unrelated user modifications.
  - Respect explicit user instructions and repository instructions that prohibit AI attribution, even when attribution is enabled in settings.
  - When attribution applies, preserve the commit subject, meaningful commit body, and any existing unrelated trailers, and append:
    - \`${footerLine}\`
${coAuthorGuidance}
  - Never append duplicate \`${footerLine}\` footers or duplicate \`Co-Authored-By\` trailers for M31A.
  - Never modify global or repository Git \`user.name\`, \`user.email\`, author/committer identity, signing configuration, or hooks to apply attribution.`.trim();
}
