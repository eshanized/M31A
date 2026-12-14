import { describe, it, expect } from 'vitest';
import { matchSkills, selectAdvertisedSkills } from './skillMatcher.js';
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
    // Framework-neutral and Vue skills advertised; React/Next hidden.
    expect(advertised).toContain('vue-nuxt');
    expect(advertised).toContain('frontend-design');
    expect(advertised).toContain('csv-tools'); // untagged legacy skill
    expect(advertised).not.toContain('react-patterns');
    expect(advertised).not.toContain('nextjs');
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

  it('selectAdvertisedSkills: backend-only profiles advertise general skills', () => {
    const backendOnly: ProjectProfile = {
      ...profileWith(['express']),
      technologies: [
        { id: 'express', name: 'Express', category: 'backend', evidence: [] },
      ],
    };
    const advertised = selectAdvertisedSkills(catalog, backendOnly).map(
      (s) => s.name,
    );
    expect(advertised).toContain('frontend-design');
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

  it('respects the limit and is deterministic', () => {
    const profile = profileWith(['next', 'react', 'tailwindcss']);
    const task = 'Build a landing page';
    const a = matchSkills(catalog, { profile, task }, { limit: 2 });
    const b = matchSkills(catalog, { profile, task }, { limit: 2 });
    expect(a).toHaveLength(2);
    expect(a).toEqual(b);
  });
});
