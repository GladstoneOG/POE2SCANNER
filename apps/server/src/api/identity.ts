import type { FastifyRequest } from 'fastify';
import type { UserIdentity } from '@poe2-scanner/shared';

function firstHeader(value: string | string[] | undefined): string | null {
  if (!value) return null;
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve dashboard user identity:
 * 1. Prefer Tailscale Serve injected headers (`Tailscale-User-Name`, `Tailscale-User-Login`).
 * 2. Fallback to lightweight `X-Scanner-User` header for local development.
 */
export function resolveUserIdentity(req: FastifyRequest): UserIdentity {
  const tsName = firstHeader(req.headers['tailscale-user-name']);
  const tsLogin = firstHeader(req.headers['tailscale-user-login']);

  if (tsName || tsLogin) {
    return {
      name: tsName || tsLogin!.split('@')[0] || tsLogin!,
      login: tsLogin,
      source: 'tailscale',
    };
  }

  const devUser = firstHeader(req.headers['x-scanner-user']);
  return {
    name: devUser || 'LocalDev',
    login: null,
    source: 'fallback',
  };
}
