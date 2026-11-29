import type { Config } from '../config/config.js';

export function listExtensions(config: Config) {
  return config.getExtensions();
}
