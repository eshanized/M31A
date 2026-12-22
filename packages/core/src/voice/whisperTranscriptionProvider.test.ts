import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WhisperTranscriptionProvider } from './whisperTranscriptionProvider.js';
import { isBinaryAvailableAsync } from '../utils/binaryCheck.js';

vi.mock('../utils/binaryCheck.js', () => ({
  isBinaryAvailableAsync: vi.fn(),
}));

describe('WhisperTranscriptionProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should throw a friendly error if whisper-stream is not available', async () => {
    vi.mocked(isBinaryAvailableAsync).mockResolvedValue(false);

    const provider = new WhisperTranscriptionProvider({
      modelPath: 'test-model.bin',
    });

    await expect(provider.connect()).rejects.toThrow(
      'The `whisper-stream` command is required for local voice mode. Please install it (e.g., `brew install whisper-cpp` on macOS).',
    );
  });
});
