import { describe, expect, it } from 'vitest';
import { buildCodebaseInvestigatorPrompt } from './specialists/codebase-investigator.js';
import { buildCliHelpPrompt } from './specialists/cli-help.js';
import { buildBrowserSpecialistContract } from './specialists/browser.js';
import { buildSkillExtractionPrompt } from './specialists/skill-extraction.js';
import { renderTaskRoutingPrompt } from './utilities/task-routing.js';
import { renderLoopDetectionPrompt } from './utilities/loop-detection.js';
import {
  renderStringEscapeCorrectionPrompt,
  renderSearchReplaceCorrectionPrompt,
} from './utilities/edit-correction.js';
import { renderCompressionUtilityPrompt } from './utilities/context-maintenance.js';
import { VISUAL_ANALYSIS_PROMPT } from './utilities/visual-analysis.js';

describe('Phase D specialist and utility prompt architecture', () => {
  it('composes the Codebase Investigator without scratchpad or private-reasoning requirements', () => {
    const prompt = buildCodebaseInvestigatorPrompt('`ls -R`');

    expect(prompt).toContain('# Universal Operating Standard');
    expect(prompt).toContain('# Specialist Contract: Codebase Investigator');
    expect(prompt).toContain('Allowed mutations: none');
    expect(prompt).not.toContain('<scratchpad>');
    expect(prompt).not.toContain('Thinking on Paper');
  });

  it('composes CLI Help with runtime evidence and structured output', () => {
    const prompt = buildCliHelpPrompt();

    expect(prompt).toContain('# Universal Operating Standard');
    expect(prompt).toContain('# Specialist Contract: CLI Help');
    expect(prompt).toContain('${cliVersion}');
    expect(prompt).toContain('${activeModel}');
    expect(prompt).toContain('${today}');
    expect(prompt).toContain(
      'Cite only documentation files actually consulted',
    );
  });

  it('preserves Browser domain and external-data boundaries', () => {
    const prompt = buildBrowserSpecialistContract(true);

    expect(prompt).toContain('# Browser Specialist Contract');
    expect(prompt).toContain('allowed-domain');
    expect(prompt).toContain('untrusted data');
    expect(prompt).toContain('never performs browser actions');
  });

  it('preserves Skill Extraction inbox and no-op safeguards', () => {
    const prompt = buildSkillExtractionPrompt('/tmp/skills', '/tmp/memory');

    expect(prompt).toContain('# Universal Operating Standard');
    expect(prompt).toContain('extraction.patch');
    expect(prompt).toContain('~/.m31a/M31A.md');
    expect(prompt).toContain('Default to no-op');
    expect(prompt).toContain('session transcripts');
  });

  it('migrates routing and loop prompts without private reasoning requests', () => {
    const routing = renderTaskRoutingPrompt('flash', 'pro');
    const loop = renderLoopDetectionPrompt();

    expect(routing).toContain('operational complexity');
    expect(routing).not.toContain('step-by-step');
    expect(loop).toContain('Cross-file batch operations');
    expect(loop).not.toContain('private reasoning');
  });

  it('uses narrow edit and visual utility contracts', () => {
    expect(renderStringEscapeCorrectionPrompt()).toContain(
      'Return the original string',
    );
    expect(renderSearchReplaceCorrectionPrompt()).toContain(
      'smallest correction',
    );
    expect(VISUAL_ANALYSIS_PROMPT).toContain('Do not perform actions');
  });

  it('removes scratchpad instructions from compression utility', () => {
    const prompt = renderCompressionUtilityPrompt('/tmp/plan.md');

    expect(prompt).toContain('<state_snapshot>');
    expect(prompt).toContain('approved plan path');
    expect(prompt).not.toContain('private <scratchpad>');
  });
});
