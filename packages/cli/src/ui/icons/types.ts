/**
 * Core type definitions for M31A's centralized Nerd Font icon system.
 */

export type IconMode = 'nerd-font' | 'ascii';

export type IconFamily = 'codicon' | 'octicon' | 'fontawesome';

export type IconCategory =
  | 'agent'
  | 'status'
  | 'tools'
  | 'files'
  | 'features'
  | 'navigation'
  | 'actions';

export type IconColorRole =
  | 'primary'
  | 'secondary'
  | 'accent'
  | 'success'
  | 'warning'
  | 'error'
  | 'link'
  | 'comment';

export interface IconDefinition {
  /** Unique semantic identifier. */
  readonly id: string;
  /** Functional domain category. */
  readonly category: IconCategory;
  /** Nerd Font icon collection family. */
  readonly family: IconFamily;
  /** Official Nerd Font glyph name (e.g. `nf-cod-check`). */
  readonly nfName: string;
  /** Unicode code point in the bundled Cascadia Mono NF font. */
  readonly codepoint: number;
  /** Rendered Nerd Font glyph character. */
  readonly glyph: string;
  /** Clean single-width (or bounded) ASCII fallback for unsupported terminals. */
  readonly ascii: string;
  /** Accessible textual description used for screen readers and fallbacks. */
  readonly label: string;
  /** Expected terminal column width in Nerd Font mode (1 for Cascadia Mono NF). */
  readonly slotWidth: number;
  /** Optional semantic color role mapped against the active theme. */
  readonly colorRole?: IconColorRole;
}
