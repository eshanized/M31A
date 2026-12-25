export const bytesToMB = (bytes: number): number => bytes / (1024 * 1024);

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = BYTES_PER_KB * 1024;
const BYTES_PER_GB = BYTES_PER_MB * 1024;

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0.0 KB';
  }
  if (bytes < BYTES_PER_MB) {
    const kb = bytes / BYTES_PER_KB;
    if (Number(kb.toFixed(1)) >= 1024) {
      return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
    }
    return `${kb.toFixed(1)} KB`;
  }
  if (bytes < BYTES_PER_GB) {
    const mb = bytes / BYTES_PER_MB;
    if (Number(mb.toFixed(1)) >= 1024) {
      return `${(bytes / BYTES_PER_GB).toFixed(2)} GB`;
    }
    return `${mb.toFixed(1)} MB`;
  }
  return `${(bytes / BYTES_PER_GB).toFixed(2)} GB`;
};
