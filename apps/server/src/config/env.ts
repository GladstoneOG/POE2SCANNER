import dotenv from 'dotenv';
import path from 'node:path';
import { REPO_ROOT } from './paths.js';

// Always load the monorepo root .env regardless of workspace cwd (e.g. `npm run start --workspace=apps/server`)
dotenv.config({ path: path.resolve(REPO_ROOT, '.env') });
// Fallback to cwd .env if someone placed an override in apps/server/.env
dotenv.config();
