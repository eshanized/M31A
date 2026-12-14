/**
 * @license
 * Copyright 2026 M31A
 * SPDX-License-Identifier: Apache-2.0
 */

export type TechnologyCategory =
  | 'framework'
  | 'backend'
  | 'styling'
  | 'ui'
  | 'test'
  | 'build'
  | 'database'
  | 'devops'
  | 'mobile';

export interface DetectionEvidence {
  /** Workspace-relative path of the file that justifies the detection. */
  source: string;
  /** Short, human-readable description of the signal found in `source`. */
  detail: string;
}

export interface DetectedTechnology {
  /** Stable machine identifier, e.g. `next`, `vue`, `tailwindcss`. */
  id: string;
  /** Display name, e.g. `Next.js`. */
  name: string;
  category: TechnologyCategory;
  /** Cleaned version/range from the manifest, when one could be read. */
  version?: string;
  evidence: DetectionEvidence[];
}

export interface LanguageVersion {
  language: string;
  version: string;
}

export interface ProjectPackageProfile {
  /** Workspace-relative directory (`apps/web`), or `.` for the root. */
  relativePath: string;
  name?: string;
  languages: string[];
  technologies: DetectedTechnology[];
  packageManagers: string[];
  /** True when the package looks like a distributable library (entry point
   * declared, no framework/backend technology of its own). */
  isLibrary?: boolean;
  /** True when the package declares a CLI entry (`bin`) and has no
   * framework/backend/mobile technology of its own. */
  isCli?: boolean;
  /** Concrete language/runtime versions from repository evidence
   * (engines, .nvmrc, requires-python, rust-version, go directive). */
  languageVersions?: LanguageVersion[];
}

export interface ProjectProfile {
  /** Absolute workspace root the profile was built for. Internal only;
   * renderers must not surface this verbatim into prompts. */
  root: string;
  /** `monorepo`, `mobile-application`, `desktop-application`,
   * `cli-application`, `web-application`, `api-application`, `application`,
   * `library`, or `unknown`. */
  projectType: string;
  isMonorepo: boolean;
  packages: ProjectPackageProfile[];
  /** Technologies aggregated across all packages, de-duplicated by id. */
  technologies: DetectedTechnology[];
  /** Package managers aggregated across all packages. */
  packageManagers: string[];
  /** Honest uncertainty notes (conflicting/ambiguous signals). */
  ambiguities: string[];
  /** True when a configured scan bound was hit and results may be partial. */
  truncated: boolean;
  observedAt: string;
}

export interface ProjectProfileServiceOptions {
  /** Maximum bytes read from any single manifest/config file. */
  maxManifestBytes?: number;
  /** Maximum number of package directories analyzed. */
  maxPackages?: number;
  /** Maximum files sampled per package for language/CSS-module signals. */
  maxSampleFilesPerPackage?: number;
  /** Maximum filesystem entries read from any single directory. */
  maxEntriesPerDirectory?: number;
  /** Maximum directories visited while sampling one package. */
  maxDirectoriesPerPackage?: number;
  /** Maximum workspace roots retained in the profile cache. */
  maxCacheEntries?: number;
}
