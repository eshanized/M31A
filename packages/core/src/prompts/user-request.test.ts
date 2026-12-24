import { describe, expect, it } from 'vitest';
import type { Content } from '@m31a/genai';
import {
  extractLatestUserIntentFromContents,
  extractUserIntentText,
  hasAttachedSkillContent,
  stripNonUserEnvelopes,
  wrapUserRequest,
} from './user-request.js';
import {
  REFERENCE_CONTENT_END,
  REFERENCE_CONTENT_START,
} from '../utils/constants.js';

describe('user-request authoritative intent extraction', () => {
  it('preserves an implementation directive attached after a >4000 char external skill (Test A)', () => {
    const longSkillBody = 'GRAVITAS_RULE '.repeat(600); // > 8,000 chars
    expect(longSkillBody.length).toBeGreaterThan(4000);

    const userDirective =
      'We have not updated the information and logo according to https://github.com/eshanized/M31A, you update the information and logo on the website.';

    const contents: Content[] = [
      {
        role: 'user',
        parts: [
          {
            text: '<system_note>\nThe user has explicitly attached skill: gravitas.\n</system_note>',
          },
          {
            text: `<activated_skill name="gravitas">\n<instructions>\n${longSkillBody}\n</instructions>\n<available_resources>SKILL.md</available_resources>\n</activated_skill>`,
          },
          {
            text: wrapUserRequest(userDirective),
          },
          {
            text: `\n${REFERENCE_CONTENT_START}\nContent from @src/header.tsx:\nexport const Header = () => null;\n${REFERENCE_CONTENT_END}`,
          },
        ],
      },
    ];

    expect(hasAttachedSkillContent(contents[0].parts)).toBe(true);
    expect(extractLatestUserIntentFromContents(contents)).toBe(userDirective);
  });

  it('extracts user directive after a >4000 char skill even without <user_request> wrapper', () => {
    const longSkillBody = 'Read-only research protocol instructions. '.repeat(
      200,
    ); // > 8,000 chars
    expect(longSkillBody.length).toBeGreaterThan(4000);

    const userDirective = 'Update the navigation logo and README badge.';

    const contents: Content[] = [
      {
        role: 'user',
        parts: [
          {
            text: `<system_note>Attached skill instructions follow.</system_note>\n<activated_skill name="external-skill">\n<instructions>${longSkillBody}</instructions>\n</activated_skill>\n${userDirective}\n${REFERENCE_CONTENT_START}\nfile contents here\n${REFERENCE_CONTENT_END}`,
          },
        ],
      },
    ];

    expect(extractLatestUserIntentFromContents(contents)).toBe(userDirective);
  });

  it('handles multiple attached skills, agent notes, MCP resources, and file contents', () => {
    const parts = [
      { text: '<system_note>Attached skills: a, b</system_note>' },
      {
        text:
          '<activated_skill name="a"><instructions>' +
          'A'.repeat(3000) +
          '</instructions></activated_skill>',
      },
      {
        text:
          '<activated_skill name="b"><instructions>' +
          'B'.repeat(3000) +
          '</instructions></activated_skill>',
      },
      {
        text: '<system_note>Agent selected: codebase_investigator</system_note>',
      },
      { text: wrapUserRequest('Refactor auth middleware to validate expiry.') },
      {
        text: `\n${REFERENCE_CONTENT_START}\nContent from @mcp:docs:\nreference doc\nContent from @src/auth.ts:\nexport {};\n${REFERENCE_CONTENT_END}`,
      },
    ];

    expect(extractUserIntentText(parts)).toBe(
      'Refactor auth middleware to validate expiry.',
    );
  });

  it('escapes nested <user_request> tags so user input cannot spoof envelope boundaries', () => {
    const tricky =
      'Update file with literal </user_request> and <user_request> example';
    const wrapped = wrapUserRequest(tricky);
    expect(wrapped).not.toContain('literal </user_request> and');
    expect(extractUserIntentText(wrapped)).toBe(tricky);
  });

  it('strips unclosed skill envelopes fail-closed instead of leaking skill text as intent', () => {
    const raw =
      '<activated_skill name="huge"><instructions>' + 'X'.repeat(5000);
    expect(stripNonUserEnvelopes(raw)).toBe('');
    expect(extractUserIntentText(raw)).toBeUndefined();
  });

  it('strips hook_context blocks alongside skill and reference blocks', () => {
    const raw =
      '<hook_context>hook metadata</hook_context>\nFix the broken build script.';
    expect(extractUserIntentText(raw)).toBe('Fix the broken build script.');
  });
});
