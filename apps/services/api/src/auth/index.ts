/** @fileoverview Auth plugin aggregator — registers all /auth routes.

 * BE-002a: POST /auth/register (registerPlugin)
 * BE-002b: POST /auth/unlock  (unlockPlugin)
 * BE-002c: POST /auth/lock   + GET /auth/status (lockPlugin)
 * BE-OPB-4: POST /auth/prelogin (preloginPlugin, ADR-008 A §3.1)
 * BE-OPB-6: POST /auth/change-password (changePasswordPlugin, ADR-008 B, C §6)
 *
 * Keeps server.ts clean: one import, one registration call.
 */

import type { FastifyInstance } from 'fastify';
import { registerPlugin } from './register';
import { unlockPlugin } from './unlock';
import { lockPlugin } from './lock';
import { refreshPlugin } from './refresh';
import { preloginPlugin } from './prelogin';
import { changePasswordPlugin } from './change-password';

export interface AuthPluginOptions {
  /** 32-byte server key for unknown-account prelogin (prelogin-key.ts). */
  preloginFakeKey: Buffer;
}

export function authPlugin(server: FastifyInstance, opts: AuthPluginOptions): void {
  registerPlugin(server);
  preloginPlugin(server, { preloginFakeKey: opts.preloginFakeKey });
  unlockPlugin(server);
  lockPlugin(server);
  refreshPlugin(server);
  changePasswordPlugin(server);
}
