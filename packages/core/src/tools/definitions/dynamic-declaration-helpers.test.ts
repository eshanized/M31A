import { describe, expect, it } from 'vitest';
import { getShellToolDescription } from './dynamic-declaration-helpers.js';

describe('getShellToolDescription', () => {
  it('documents universal CLI discovery and its permission boundary', () => {
    const description = getShellToolDescription(false, false);
    expect(description).toContain(
      'Any executable available on the effective PATH can be invoked',
    );
    expect(description).toContain(
      'there is no vendor-specific CLI allowlist',
    );
    expect(description).toContain(
      'Finding an executable does not grant network, filesystem, daemon/socket, or credential access',
    );
    expect(description).toContain(
      'request only the specific additional permissions needed',
    );
  });
});
