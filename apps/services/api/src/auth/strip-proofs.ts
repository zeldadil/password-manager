/** @fileoverview AR-2 on every error path of the proof-carrying auth routes
 * (t_85fbdb70).
 *
 * The handlers delete the wire copy of each proof from `request.body` once it
 * is decoded. A 400 raised BEFORE that point — in `preValidation` (forbidden
 * field), by the Fastify `required` schema, or by the handler's own strict
 * validator — used to leave the proofs on `request.body` for every later stage
 * (error handler, onSend, onResponse).
 *
 * `stripOnError` returns a route-level `onError` hook. Fastify runs onError
 * hooks for every error sent on the route (hook, schema or handler), BEFORE the
 * error handler and before onSend/onResponse, so the proofs are deleted before
 * anything else sees the failing request. Nothing here reads or logs a value.
 */

import type { FastifyRequest } from 'fastify';

export function stripOnError(keys: readonly string[]) {
  return async function stripProofsOnError(request: FastifyRequest): Promise<void> {
    const body = request.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return;
    const record = body as Record<string, unknown>;
    for (const key of keys) delete record[key];
  };
}
