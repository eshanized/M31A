import { describe, it, expect } from 'vitest';
import {
  matchSkills,
  selectAdvertisedSkills,
  resolveTargetPackage,
  mentionedFrameworkTags,
} from './skillMatcher.js';
import type { SkillDefinition } from '../skills/skillLoader.js';
import type { ProjectProfile } from './types.js';

function skill(
  partial: Partial<SkillDefinition> & { name: string },
): SkillDefinition {
  return {
    description: partial.description ?? '',
    location: `/skills/${partial.name}/SKILL.md`,
    body: '',
    ...partial,
  };
}

function profileWith(ids: string[]): ProjectProfile {
  return {
    root: '/workspace',
    projectType: 'web-application',
    isMonorepo: false,
    packages: [
      {
        relativePath: '.',
        languages: [],
        technologies: [],
        packageManagers: [],
      },
    ],
    technologies: ids.map((id) => ({
      id,
      name: id,
      category: 'framework' as const,
      evidence: [],
    })),
    packageManagers: [],
    ambiguities: [],
    truncated: false,
    observedAt: new Date().toISOString(),
  };
}

const catalog: SkillDefinition[] = [
  skill({
    name: 'frontend-design',
    description: 'Visual design for web pages',
    applicability: ['frontend', 'design', 'accessibility'],
  }),
  skill({
    name: 'nextjs',
    description: 'Next.js app guidance',
    applicability: ['next', 'frontend'],
  }),
  skill({
    name: 'react-patterns',
    description: 'React hooks and components',
    applicability: ['react', 'frontend'],
  }),
  skill({
    name: 'vue-nuxt',
    description: 'Vue and Nuxt guidance',
    applicability: ['vue', 'nuxt', 'frontend'],
  }),
  skill({
    name: 'tailwind-styling',
    description: 'Tailwind CSS styling',
    applicability: ['tailwindcss', 'styling'],
  }),
  skill({
    name: 'web-accessibility',
    description: 'Accessibility checks',
    applicability: ['accessibility', 'frontend'],
  }),
  skill({
    name: 'docs-writer',
    description: 'Technical documentation',
    applicability: ['documentation'],
  }),
  skill({
    name: 'csv-tools',
    description: 'Spreadsheet and tabular data helpers',
  }),
  skill({
    name: 'disabled-next',
    description: 'Disabled Next skill',
    applicability: ['next'],
    disabled: true,
  }),
];

describe('matchSkills', () => {
  it('selects stack + design skills for a Next.js landing page task', () => {
    const matches = matchSkills(catalog, {
      profile: profileWith(['next', 'react', 'tailwindcss', 'typescript']),
      task: 'Build a landing page with a hero section and accessible navigation',
    });
    const names = matches.map((m) => m.name);
    expect(names).toContain('nextjs');
    expect(names).toContain('frontend-design');
    expect(names).toContain('tailwind-styling');
    expect(names).toContain('web-accessibility');
    expect(names).not.toContain('vue-nuxt');
    expect(names).not.toContain('disabled-next');
  });

  it('does not offer React/Next skills for a detected Vue/Nuxt project', () => {
    const matches = matchSkills(catalog, {
      profile: profileWith(['vue', 'nuxt', 'typescript']),
      task: 'Build a landing page component',
    });
    const names = matches.map((m) => m.name);
    expect(names).toContain('vue-nuxt');
    expect(names).not.toContain('react-patterns');
    expect(names).not.toContain('nextjs');
  });

  it('still offers a mentioned framework even when it is not detected', () => {
    const matches = matchSkills(catalog, {
      profile: profileWith(['vue', 'nuxt']),
      task: 'Compare this approach with the React version',
    });
    expect(matches.map((m) => m.name)).toContain('react-patterns');
  });

  it('keeps documentation tasks away from the web pack', () => {
    const matches = matchSkills(catalog, {
      profile: profileWith(['next', 'react']),
      task: 'Update the documentation and README for the project',
    });
    const names = matches.map((m) => m.name);
    expect(names).toContain('docs-writer');
    expect(names).not.toContain('nextjs');
    expect(names).not.toContain('frontend-design');
    expect(names).not.toContain('react-patterns');
  });

  it('falls back to keyword matching for legacy skills without tags', () => {
    const matches = matchSkills(catalog, {
      task: 'Help me clean this spreadsheet data',
    });
    expect(matches.map((m) => m.name)).toContain('csv-tools');
  });

  it('selectAdvertisedSkills: without a task, profile overlap decides', () => {
    const advertised = selectAdvertisedSkills(
      catalog,
      profileWith(['vue', 'nuxt']),
    ).map((s) => s.name);
    // Strict profile rule: only technology-overlapping tagged skills.
    expect(advertised).toContain('vue-nuxt');
    expect(advertised).toContain('csv-tools'); // untagged legacy skill
    expect(advertised).not.toContain('react-patterns');
    expect(advertised).not.toContain('nextjs');
    expect(advertised).not.toContain('frontend-design');
  });

  it('selectAdvertisedSkills: a documentation task hides tagged web skills', () => {
    const advertised = selectAdvertisedSkills(
      catalog,
      profileWith(['next', 'react']),
      'Update the documentation README',
    ).map((s) => s.name);
    expect(advertised).toContain('docs-writer');
    expect(advertised).toContain('csv-tools');
    expect(advertised).not.toContain('nextjs');
    expect(advertised).not.toContain('frontend-design');
  });

  it('selectAdvertisedSkills: no profile and no task advertises untagged only', () => {
    const advertised = selectAdvertisedSkills(catalog).map((s) => s.name);
    expect(advertised).toEqual(['csv-tools']);
  });

  it('selectAdvertisedSkills: task with no matches falls back to profile rule', () => {
    const advertised = selectAdvertisedSkills(
      catalog,
      profileWith(['vue', 'nuxt']),
      'zzqqx unrelated wobble',
    ).map((s) => s.name);
    expect(advertised).toContain('vue-nuxt');
    expect(advertised).not.toContain('react-patterns');
  });

  it('selectAdvertisedSkills: explicit mention bypasses docs and framework gates', () => {
    const advertised = selectAdvertisedSkills(
      catalog,
      profileWith(['vue', 'nuxt']),
      'Update the documentation comparing with React',
    ).map((s) => s.name);
    expect(advertised).toContain('react-patterns');
  });

  it('selectAdvertisedSkills: disabled skills are never advertised', () => {
    const advertised = selectAdvertisedSkills(
      catalog,
      profileWith(['next']),
      'Build a Next landing page',
    ).map((s) => s.name);
    expect(advertised).not.toContain('disabled-next');
  });

  it('matchSkills: framework skills are offered without a profile', () => {
    const matches = matchSkills(catalog, { task: 'Build a React app page' });
    expect(matches.map((m) => m.name)).toContain('react-patterns');
  });

  it('matchSkills: duplicate name tokens and duplicate tags do not inflate scores', () => {
    const duplicateName = skill({ name: 'react-react', description: '' });
    const singleName = skill({ name: 'react', description: '' });
    const namedMatches = matchSkills(
      [duplicateName, singleName],
      { task: 'update react component' },
      { limit: 50 },
    );
    expect(namedMatches.find((m) => m.name === 'react-react')?.score).toBe(
      namedMatches.find((m) => m.name === 'react')?.score,
    );

    const duplicateTags = skill({
      name: 'react-dupe-tags',
      description: '',
      applicability: ['react', 'react'],
    });
    const singleTag = skill({
      name: 'react-single-tag',
      description: '',
      applicability: ['react'],
    });
    const tagMatches = matchSkills(
      [duplicateTags, singleTag],
      { profile: profileWith(['react']), task: 'update react component' },
      { limit: 50 },
    );
    expect(tagMatches.find((m) => m.name === 'react-dupe-tags')?.score).toBe(
      tagMatches.find((m) => m.name === 'react-single-tag')?.score,
    );
  });

  it('matchSkills: empty task and limit zero stay deterministic', () => {
    // Empty task still matches on project technology alone.
    expect(
      matchSkills(catalog, { profile: profileWith(['next']), task: '' }).map(
        (m) => m.name,
      ),
    ).toEqual(['nextjs']);
    expect(
      matchSkills(
        catalog,
        { profile: profileWith(['next']), task: 'landing page' },
        { limit: 0 },
      ),
    ).toEqual([]);
    expect(
      selectAdvertisedSkills(catalog, profileWith(['next']), ''),
    ).toBeDefined();
  });

  it('matches react-router via the fallback alias path', () => {
    const rr = skill({
      name: 'react-router-skill',
      description: 'Routing with react-router',
      applicability: ['react-router'],
    });
    const matches = matchSkills([rr], {
      profile: profileWith(['vue']),
      task: 'Build routing with react-router',
    });
    expect(matches.map((m) => m.name)).toContain('react-router-skill');
  });

  it('matchSkills tolerates a missing task at runtime', () => {
    const matches = matchSkills(catalog, {
      profile: profileWith(['next']),
    } as unknown as { profile: ProjectProfile; task: string });
    expect(matches.map((m) => m.name)).toContain('nextjs');
  });

  it('selectAdvertisedSkills: backend-only profiles hide unrelated general skills', () => {
    const backendOnly: ProjectProfile = {
      ...profileWith(['express']),
      technologies: [
        { id: 'express', name: 'Express', category: 'backend', evidence: [] },
      ],
    };
    const advertised = selectAdvertisedSkills(catalog, backendOnly).map(
      (s) => s.name,
    );
    // Strict fallback: no technology overlap for frontend-design.
    expect(advertised).not.toContain('frontend-design');
    expect(advertised).toContain('csv-tools');
  });

  it('selectAdvertisedSkills: styling-only profiles hide general web skills', () => {
    const stylingOnly: ProjectProfile = {
      ...profileWith(['tailwindcss']),
      technologies: [
        {
          id: 'tailwindcss',
          name: 'Tailwind CSS',
          category: 'styling',
          evidence: [],
        },
      ],
    };
    const advertised = selectAdvertisedSkills(catalog, stylingOnly).map(
      (s) => s.name,
    );
    expect(advertised).toContain('tailwind-styling');
    expect(advertised).not.toContain('frontend-design');
  });

  it('mobile skills are exclusive to their detected platform stack', () => {
    const mobileSkills = [
      skill({
        name: 'mobile-development',
        description: 'Mobile apps with React Native, Expo, or Flutter',
        applicability: [
          'mobile',
          'react-native',
          'expo',
          'flutter',
          'capacitor',
        ],
      }),
    ];
    const flutterAdvertised = selectAdvertisedSkills(
      mobileSkills,
      profileWith(['flutter']),
    ).map((s) => s.name);
    expect(flutterAdvertised).toContain('mobile-development');

    const webAdvertised = selectAdvertisedSkills(
      mobileSkills,
      profileWith(['next']),
      'Build a mobile landing page',
    ).map((s) => s.name);
    expect(webAdvertised).not.toContain('mobile-development');

    const mentioned = selectAdvertisedSkills(
      mobileSkills,
      profileWith(['next']),
      'Port this to Flutter',
    ).map((s) => s.name);
    expect(mentioned).toContain('mobile-development');
  });

  it('handles nameless and technology-free packages in ambiguous scope', () => {
    const profile = monoProfile();
    profile.packages[0] = {
      relativePath: 'apps/empty',
      name: undefined,
      languages: [],
      technologies: [],
      packageManagers: [],
    };
    expect(resolveTargetPackage(profile, 'Build a landing page')).toMatchObject(
      { kind: 'ambiguous' },
    );
    const names = matchedNames('Build a landing page', profile);
    expect(names).toContain('frontend-design');
    expect(names).not.toContain('nextjs');
  });

  it('honors an explicit packagePath in selectAdvertisedSkills', () => {
    const advertised = selectAdvertisedSkills(
      monoSkills,
      monoProfile(),
      'Update the landing page',
      { packagePath: 'packages/api' },
    ).map((s) => s.name);
    expect(advertised).toContain('backend-api');
    expect(advertised).not.toContain('nextjs');
    expect(advertised).not.toContain('vue-nuxt');
  });

  it('uses profile-level technologies when no packages are recorded', () => {
    const profile: ProjectProfile = {
      ...profileWith(['next']),
      packages: [],
    };
    const names = matchSkills(catalog, {
      profile,
      task: 'Build a landing page',
    }).map((m) => m.name);
    expect(names).toContain('nextjs');
    expect(names).not.toContain('vue-nuxt');
  });

  it('generic tags do not smuggle framework skills past the gate', () => {
    const angularSkill = skill({
      name: 'angular',
      description: 'Angular guidance',
      applicability: ['angular', 'frontend', 'typescript'],
    });
    const foundationsSkill = skill({
      name: 'frontend-foundations',
      description: 'Frontend foundations',
      applicability: ['frontend', 'typescript', 'javascript'],
    });
    const advertised = selectAdvertisedSkills(
      [angularSkill, foundationsSkill],
      profileWith(['typescript', 'react']),
    ).map((s) => s.name);
    expect(advertised).not.toContain('angular');
    expect(advertised).toContain('frontend-foundations');
  });

  it('respects the limit and is deterministic', () => {
    const profile = profileWith(['next', 'react', 'tailwindcss']);
    const task = 'Build a landing page';
    const a = matchSkills(catalog, { profile, task }, { limit: 2 });
    const b = matchSkills(catalog, { profile, task }, { limit: 2 });
    expect(a).toHaveLength(2);
    expect(a).toEqual(b);
  });

  // --- PR #196 review: framework mentions, monorepo scoping, fallback ---

  it('recognizes explicit framework mentions without ordinary-word false positives', () => {
    const positives: Array<readonly [string, string]> = [
      ['Build a Next.js application', 'next'],
      ['Build with NextJS', 'next'],
      ['Implement this using Vue', 'vue'],
      ['Fix the NestJS API', 'nestjs'],
      ['Port this to Flutter', 'flutter'],
      ['Add a React component', 'react'],
      ['Ship it with Electron', 'electron'],
    ];
    for (const [task, tag] of positives) {
      expect(mentionedFrameworkTags(task)).toContain(tag);
    }
    const negatives: Array<readonly [string, string]> = [
      ['What should I do next?', 'next'],
      ['Next, update the README', 'next'],
      ['Move to the next section', 'next'],
      ['How should we react to this?', 'react'],
      ['nextjsfoo is not a framework', 'next'],
      ['foovue is not a framework', 'vue'],
    ];
    for (const [task, tag] of negatives) {
      expect(mentionedFrameworkTags(task)).not.toContain(tag);
    }
  });

  const monoSkills: SkillDefinition[] = [
    skill({
      name: 'frontend-design',
      description: 'UI design guidance',
      applicability: ['frontend', 'design', 'accessibility'],
    }),
    skill({
      name: 'nextjs',
      description: 'Next.js guidance',
      applicability: ['next', 'react', 'frontend', 'api'],
    }),
    skill({
      name: 'vue-nuxt',
      description: 'Vue guidance',
      applicability: ['vue', 'nuxt', 'frontend'],
    }),
    skill({
      name: 'backend-api',
      description: 'API backend guidance',
      applicability: ['api', 'backend', 'express'],
    }),
    skill({
      name: 'docs-writer',
      description: 'Documentation guidance',
      applicability: ['documentation'],
    }),
  ];

  function monoProfile(): ProjectProfile {
    const tech = (
      id: string,
      category: ProjectProfile['technologies'][number]['category'],
    ) => ({
      id,
      name: id,
      category,
      evidence: [],
    });
    return {
      root: '/mono',
      projectType: 'monorepo',
      isMonorepo: true,
      packages: [
        {
          relativePath: 'apps/frontend',
          name: 'frontend',
          languages: ['TypeScript'],
          technologies: [tech('next', 'framework'), tech('react', 'framework')],
          packageManagers: ['pnpm'],
        },
        {
          relativePath: 'apps/dashboard',
          name: 'dashboard',
          languages: ['TypeScript'],
          technologies: [tech('vue', 'framework'), tech('nuxt', 'framework')],
          packageManagers: ['npm'],
        },
        {
          relativePath: 'packages/api',
          name: 'api',
          languages: ['TypeScript'],
          technologies: [tech('express', 'backend')],
          packageManagers: ['pnpm'],
        },
      ],
      technologies: [
        tech('next', 'framework'),
        tech('react', 'framework'),
        tech('vue', 'framework'),
        tech('nuxt', 'framework'),
        tech('express', 'backend'),
      ],
      packageManagers: ['npm', 'pnpm'],
      ambiguities: [],
      truncated: false,
      observedAt: new Date().toISOString(),
    };
  }

  function matchedNames(
    task: string,
    profile: ProjectProfile = monoProfile(),
  ): string[] {
    return matchSkills(monoSkills, { profile, task }, { limit: 50 }).map(
      (m) => m.name,
    );
  }

  it('resolves target packages from paths, names, and frameworks', () => {
    const profile = monoProfile();
    expect(
      resolveTargetPackage(profile, 'Update apps/frontend/page.tsx'),
    ).toMatchObject({
      kind: 'package',
      pkg: { relativePath: 'apps/frontend' },
    });
    expect(
      resolveTargetPackage(profile, 'Fix the dashboard widgets'),
    ).toMatchObject({
      kind: 'package',
      pkg: { relativePath: 'apps/dashboard' },
    });
    expect(
      resolveTargetPackage(profile, 'Add rate limiting in the api service'),
    ).toMatchObject({ kind: 'package', pkg: { relativePath: 'packages/api' } });
    expect(
      resolveTargetPackage(profile, 'Update the landing page'),
    ).toMatchObject({ kind: 'ambiguous' });
    expect(
      resolveTargetPackage(profile, 'anything', 'packages/api/'),
    ).toMatchObject({ kind: 'package', pkg: { relativePath: 'packages/api' } });
    expect(
      resolveTargetPackage(profile, 'Update ./apps/frontend.'),
    ).toMatchObject({
      kind: 'package',
      pkg: { relativePath: 'apps/frontend' },
    });
    expect(
      resolveTargetPackage(profile, 'Patch /apps/dashboard:'),
    ).toMatchObject({
      kind: 'package',
      pkg: { relativePath: 'apps/dashboard' },
    });
    // Every tokenizer separator around the path token.
    expect(
      resolveTargetPackage(profile, ' \t\n\r"\'`,;()[]apps/frontend'),
    ).toMatchObject({
      kind: 'package',
      pkg: { relativePath: 'apps/frontend' },
    });
    // Unknown explicit path falls through to task evidence (ambiguous here).
    expect(
      resolveTargetPackage(profile, 'Update the landing page', 'nope/nope'),
    ).toMatchObject({ kind: 'ambiguous' });
    // Single-package and empty profiles.
    expect(
      resolveTargetPackage(profileWith(['next']), 'whatever'),
    ).toMatchObject({ kind: 'package' });
    expect(
      resolveTargetPackage({ ...profileWith([]), packages: [] }, 'whatever'),
    ).toEqual({ kind: 'none' });
  });

  it('scopes monorepo matching to the targeted package', () => {
    expect(matchedNames('Update the landing page in apps/frontend')).toContain(
      'nextjs',
    );
    expect(
      matchedNames('Update the landing page in apps/frontend'),
    ).not.toContain('vue-nuxt');
    expect(
      matchedNames('Update the landing page in apps/frontend'),
    ).not.toContain('backend-api');

    expect(matchedNames('Improve navigation in apps/dashboard')).toContain(
      'vue-nuxt',
    );
    expect(matchedNames('Improve navigation in apps/dashboard')).not.toContain(
      'nextjs',
    );

    const apiTask = matchedNames('Add a rate-limited endpoint in packages/api');
    expect(apiTask).toContain('backend-api');
    expect(apiTask).not.toContain('nextjs');
    expect(apiTask).not.toContain('vue-nuxt');
  });

  it('keeps documentation tasks out of framework skills in monorepos', () => {
    const names = matchedNames(
      'Update the documentation README in apps/frontend',
    );
    expect(names).toContain('docs-writer');
    expect(names).not.toContain('nextjs');
    expect(names).not.toContain('vue-nuxt');
    expect(names).not.toContain('backend-api');
  });

  it('lets an explicit framework mention override the targeted package', () => {
    const names = matchedNames(
      'In apps/frontend, compare with the Vue approach',
    );
    expect(names).toContain('vue-nuxt');
    expect(names).toContain('nextjs');
  });

  it('stays neutral when the monorepo target is ambiguous', () => {
    const names = matchedNames('Build a landing page');
    expect(names).toContain('frontend-design');
    expect(names).not.toContain('nextjs');
    expect(names).not.toContain('vue-nuxt');
    expect(names).not.toContain('backend-api');
  });

  it('resolves same-framework multi-app ambiguity via explicit mention', () => {
    const profile = monoProfile();
    profile.packages[1] = {
      ...profile.packages[1],
      relativePath: 'apps/admin',
      name: 'admin',
      technologies: [
        { id: 'next', name: 'next', category: 'framework', evidence: [] },
        { id: 'react', name: 'react', category: 'framework', evidence: [] },
      ],
    };
    const names = matchedNames('Update the Next.js landing page', profile);
    expect(names).toContain('nextjs');
    expect(names).not.toContain('vue-nuxt');
    expect(names).not.toContain('backend-api');
  });

  it('strict profile-only fallback hides unrelated domains', () => {
    const domainSkills: SkillDefinition[] = [
      ...monoSkills,
      skill({
        name: 'database-design',
        description: 'Database guidance',
        applicability: ['database', 'postgresql'],
      }),
      skill({
        name: 'devops-delivery',
        description: 'DevOps guidance',
        applicability: ['devops', 'docker'],
      }),
      skill({
        name: 'mobile-development',
        description: 'Mobile guidance',
        applicability: ['mobile', 'flutter'],
      }),
      skill({
        name: 'testing-quality',
        description: 'Testing guidance',
        applicability: ['testing', 'debugging'],
      }),
    ];
    const nextProfile = profileWith([
      'next',
      'react',
      'tailwindcss',
      'typescript',
    ]);
    const advertised = selectAdvertisedSkills(domainSkills, nextProfile).map(
      (s) => s.name,
    );
    expect(advertised).toContain('nextjs');
    expect(advertised).not.toContain('database-design');
    expect(advertised).not.toContain('devops-delivery');
    expect(advertised).not.toContain('mobile-development');
    expect(advertised).not.toContain('documentation-writing');
    expect(advertised).not.toContain('testing-quality');
  });

  it('task intent selects the right domain expertise', () => {
    const domainSkills: SkillDefinition[] = [
      skill({
        name: 'frontend-design',
        description: 'UI design',
        applicability: ['frontend', 'design'],
      }),
      skill({
        name: 'database-design',
        description: 'Database guidance',
        applicability: ['database', 'postgresql'],
      }),
      skill({
        name: 'devops-delivery',
        description: 'DevOps guidance',
        applicability: ['devops', 'docker'],
      }),
      skill({
        name: 'testing-quality',
        description: 'Testing guidance',
        applicability: ['testing', 'debugging'],
      }),
      skill({
        name: 'mobile-development',
        description: 'Mobile guidance',
        applicability: ['mobile', 'flutter'],
      }),
    ];
    const profile = profileWith(['next', 'typescript']);
    const namesFor = (task: string) =>
      matchSkills(domainSkills, { profile, task }, { limit: 50 }).map(
        (m) => m.name,
      );

    expect(namesFor('Add a database migration for Postgres')).toContain(
      'database-design',
    );
    expect(namesFor('Set up Docker CI pipeline deployment')).toContain(
      'devops-delivery',
    );
    expect(namesFor('Write tests for the checkout flow')).toContain(
      'testing-quality',
    );
    const responsive = namesFor('Improve responsive mobile navigation');
    expect(responsive).toContain('frontend-design');
    expect(responsive).not.toContain('mobile-development');
    expect(namesFor('Build a landing page')).toContain('frontend-design');
    expect(namesFor('Build a landing page')).not.toContain('database-design');
  });
});
