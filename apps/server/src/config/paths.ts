import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// apps/server/src/config -> repo root is ../../../../
export const REPO_ROOT = path.resolve(__dirname, '../../../..');

export function resolveDbPath(): string {
  const envPath = process.env.DB_PATH?.trim();
  if (!envPath) {
    return path.resolve(REPO_ROOT, 'data/poe2-scanner.sqlite');
  }
  return path.isAbsolute(envPath) ? envPath : path.resolve(REPO_ROOT, envPath);
}

export function resolveWebDistPath(): string {
  return path.resolve(REPO_ROOT, 'apps/web/dist');
}
