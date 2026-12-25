import { describe, it, expect } from 'vitest';

import { bytesToMB, formatBytes } from './formatters.js';

describe('bytesToMB', () => {
  it('converts bytes to megabytes', () => {
    expect(bytesToMB(0)).toBe(0);
    expect(bytesToMB(512 * 1024)).toBeCloseTo(0.5, 5);
    expect(bytesToMB(5 * 1024 * 1024)).toBe(5);
  });
});

describe('formatBytes', () => {
  it('formats values below one megabyte in KB', () => {
    expect(formatBytes(512 * 1024)).toBe('512.0 KB');
  });

  it('formats values below one gigabyte in MB', () => {
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('returns 0 for negative or non-finite byte counts instead of emitting NaN/negative units', () => {
    expect(formatBytes(-2048)).toBe('0.0 KB');
    expect(formatBytes(NaN)).toBe('0.0 KB');
    expect(formatBytes(Infinity)).toBe('0.0 KB');
  });

  it('promotes values that round up to the next unit boundary', () => {
    expect(formatBytes(1024 * 1024 - 1)).toBe('1.0 MB');
    expect(formatBytes(1024 * 1024 * 1024 - 1)).toBe('1.00 GB');
  });

  it('formats values of one gigabyte or larger in GB', () => {
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB');
  });
});
