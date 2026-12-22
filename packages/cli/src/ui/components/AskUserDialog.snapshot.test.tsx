import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QuestionType, type Question } from '@m31a/core';
import { renderWithProviders } from '../../test-utils/render.js';
import { AskUserDialog } from './AskUserDialog.js';

describe('<AskUserDialog /> visual snapshots', () => {
  let mockTime = 0;

  beforeEach(() => {
    mockTime = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (mockTime += 50));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches single-choice question snapshot', async () => {
    const questions: Question[] = [
      {
        question: 'Which authentication strategy should we implement?',
        header: 'Auth',
        type: QuestionType.CHOICE,
        options: [
          { label: 'OAuth 2.0', description: 'Industry standard with SSO' },
          { label: 'API Key', description: 'Simple bearer token auth' },
        ],
        multiSelect: false,
      },
    ];

    const renderResult = await renderWithProviders(
      <AskUserDialog
        questions={questions}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        width={90}
      />,
      { width: 90 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });

  it('matches multi-select question snapshot at narrow width', async () => {
    const questions: Question[] = [
      {
        question: 'Which checks should run before committing?',
        header: 'Checks',
        type: QuestionType.CHOICE,
        options: [
          { label: 'Typecheck', description: 'Run tsc verification' },
          { label: 'Lint', description: 'Run ESLint rules' },
        ],
        multiSelect: true,
      },
    ];

    const renderResult = await renderWithProviders(
      <AskUserDialog
        questions={questions}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
        width={60}
      />,
      { width: 60 },
    );

    await expect(renderResult).toMatchSvgSnapshot();
    renderResult.unmount();
  });
});
