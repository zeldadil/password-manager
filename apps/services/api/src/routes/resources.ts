/** @fileoverview Resource CRUD — POST/GET/PATCH/DELETE /api/v1/resources (BE-003b).
 *
 * Resource/secret split (ADR-003 §3.3, ADR-001 §1): the API stores and
 * returns `secretCiphertext`/`secretIv`/`secretTag` as opaque base64 blobs
 * — it never decrypts them, never sees the plaintext secret, and performs
 * no crypto of its own here. The client encrypts client-side with the
 * vault key (ADR-002 §4.3) before submitting, and decrypts client-side
 * after fetching.
 *
 * Metadata encryption is opt-in per resource (`metadataEncrypted`): when
 * true, the plaintext `username`/`uri`/`description` fields are never
 * persisted or returned — only the encrypted blob is — same
 * server-blind-to-plaintext guarantee as the secret itself.
 *
 * Authorization (BE-003f, ADR-003 §6.1-6.2):
 *  - GET (single): requires Read+.
 *  - PATCH, DELETE: require Update+ (Update level already includes
 *    delete rights per the level table in §3.5 — Owner is NOT required).
 *  - Effective level = max(ownership, direct user grant, group grant), so
 *    a grantee may act on a resource outside their own vault; single-item
 *    routes fetch by id only (no vault filter) and let `requirePermission`
 *    decide 404 (no access) vs 403 (access below the required level) vs
 *    allow.
 *  - LIST and CREATE remain scoped to the caller's own vault only
 *    (unchanged from BE-003b) — same reasoning as folders.ts: the ADR-004
 *    listResources description is "in authenticated user's vault", and
 *    cross-vault aggregation is a materially different feature than
 *    enforcing access on a request that already names a target.
 *
 * Folder permission mask propagation (BE-003g, ADR-003 §3.4/§3.5): after a
 * resource is created in, or moved (via PATCH folderId) into, a folder that
 * carries a `permissionMask`, the mask is applied to the resource — but
 * only "where possible": only when the acting user has Owner permission on
 * the resource (see `applyFolderPermissionMask` in services/permissions.ts
 * for the exact rule). This is a one-time copy at create/move time, not
 * continuous enforcement — moving the resource back out does not revoke
 * what was granted.
 *
 * Search (BE-003h, ADR-004 `filter[]`): `GET /resources?filter[search]=term`
 * (or `filter[]=search:term`) performs a case-insensitive substring search
 * across name/username/uri — see `buildSearchCondition` below for the exact
 * columns and the metadataEncrypted interaction. `include[]`/`include=` was
 * already parsed by the query middleware (BE-001e) before this task; this
 * module already always returns `tagIds`/`permissionIds` per the ADR-004
 * Resource schema (which has no embedded-object fields for these relations,
 * only id arrays), so no change was needed there for `include=tags,
 * permissions` to already "work" in the sense the schema defines. `folder`
 * is accepted as a valid include token but there is no `folder` field on
 * the Resource schema to expand it into — embedding a full Folder object
 * would be a schema change outside this task's single acceptance criterion
 * ("searches metadata"), so it remains a no-op today.
 *
 * Tag filter (t_6c134a63, ADR-004 `filter[tag]`): `GET /resources?filter[tag]=<tagId>`
 * (or `filter[]=tag:<tagId>`) keeps only the caller's resources carrying that
 * tag, ANDed with any search. A malformed/empty/repeated tag id → 400 on
 * `/filter[tag]`; another user's tag, an unknown id and a soft-deleted tag all
 * give the same 200 + empty list. See `parseTagFilter` / `buildTagCondition`.
 *
 * Explicitly OUT of scope (per ADR-003 §3.4/§6.3 and the BE-003 task
 * breakdown):
 *  - Tag entity CRUD (creating/renaming/deleting tags) — BE-003e. This
 *    module only attaches/detaches EXISTING tag ids via the
 *    `resource_tags` junction, matching the ADR-004 `tagIds` field on the
 *    resource itself.
 *  - Permission grant/revoke endpoints — no task in the current backlog
 *    creates them yet; this module only *enforces* grants that already
 *    exist in the `permissions` table.
 *
 * AR-2: no secret ever reaches a log line or an error message — every
 * ciphertext/iv/tag field is treated as opaque bytes, in one direction
 * only (base64 decode on write, base64 encode on read).
 *
 * Client-chosen id and secret-format checks (BE-RES-2, t_7d75c413,
 * ADR-010 §5/§9/§10):
 *  - POST requires `id`, a canonical lowercase UUID v4 the client generated
 *    (it is bound into the secret's AAD, §4). Missing/malformed → 400 on
 *    `/id`. An id that already exists anywhere — any vault, soft-deleted or
 *    not — → 409 on `/id`, the same response whoever owns it. The server
 *    never replaces the id.
 *  - POST and PATCH strict-decode the secret fields: secretIv = 12 bytes,
 *    secretTag = 16 bytes, secretCiphertext >= 1 byte, else 400 naming the
 *    field (resource-body.ts, run as a preValidation hook on the raw body).
 *  - A secretIv already stored in the same vault (unique index
 *    uq_resources_vault_secret_iv) → 409 on `/secretIv` + a `warn` log line
 *    `securityEvent: 'resource_secret_iv_reuse'` carrying ids only.
 */

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db, type Db } from '../db';
import { folders, permissions, resourceTags, resources, tags } from '../schema';
import { httpError } from '../middleware/error-handler';
import { requireActiveSession, requireOwnVault } from '../middleware/auth-guard';
import { queryPreHandler } from '../middleware/query';
import {
  requirePermission,
  applyFolderPermissionMask,
  type PermissionLevel,
} from '../services/permissions';
import {
  resourceIdError,
  UUID_V4_CANONICAL,
  validateSecretFields,
  type DecodedSecretFields,
  type ResourceBodyError,
} from './resource-body';

// ─── Types ──────────────────────────────────────────────────────────────────

const RESOURCE_TYPES = ['password-and-description', 'username-password-uri'] as const;
type ResourceType = (typeof RESOURCE_TYPES)[number];

export interface CreateResourceBody {
  /** Client-generated canonical lowercase UUID v4 (ADR-010 §5). */
  id: string;
  vaultId?: string;
  name: string;
  username?: string | null;
  uri?: string | null;
  description?: string | null;
  type: ResourceType;
  secretCiphertext: string; // base64
  secretIv: string; // base64
  secretTag: string; // base64
  metadataEncrypted?: boolean;
  metadataCiphertext?: string | null; // base64
  metadataIv?: string | null; // base64
  metadataTag?: string | null; // base64
  favorite?: boolean;
  folderId?: string | null;
  tagIds?: string[];
}

export interface UpdateResourceBody {
  name?: string;
  username?: string | null;
  uri?: string | null;
  description?: string | null;
  type?: ResourceType;
  secretCiphertext?: string;
  secretIv?: string;
  secretTag?: string;
  metadataEncrypted?: boolean;
  metadataCiphertext?: string | null;
  metadataIv?: string | null;
  metadataTag?: string | null;
  favorite?: boolean;
  folderId?: string | null;
  tagIds?: string[];
}

interface ResourceDTO {
  id: string;
  vaultId: string;
  ownerId: string;
  name: string;
  username: string | null;
  uri: string | null;
  description: string | null;
  type: string;
  secretCiphertext: string;
  secretIv: string;
  secretTag: string;
  metadataEncrypted: boolean;
  metadataCiphertext: string | null;
  metadataIv: string | null;
  metadataTag: string | null;
  favorite: boolean;
  folderId: string | null;
  tagIds: string[];
  permissionIds: string[];
  createdAt: string;
  updatedAt: string;
  deleted: boolean;
}

type ResourceRow = typeof resources.$inferSelect;

// ─── Base64 helpers ─────────────────────────────────────────────────────────
// The API treats every ciphertext/iv/tag field as opaque bytes — it never
// inspects or transforms the plaintext they represent, only the wire
// encoding (base64 string on the wire, Buffer in the DB).

// Exported (BE-003i) so the wire-encoding roundtrip these two pure
// functions implement — base64 in, Buffer for the DB, base64 back out —
// has dedicated unit coverage independent of the full POST/GET HTTP cycle.
export function b64ToBuffer(value: string, field: string): Buffer {
  if (typeof value !== 'string' || value.length === 0) {
    throw httpError(400, `${field} must be a non-empty base64 string`);
  }
  try {
    return Buffer.from(value, 'base64');
  } catch {
    throw httpError(400, `${field} is not valid base64`);
  }
}

export function bufferToB64(value: Buffer | null): string | null {
  return value ? value.toString('base64') : null;
}

// ─── Serialization ──────────────────────────────────────────────────────────

async function toDTO(row: ResourceRow): Promise<ResourceDTO> {
  const [tagRows, permissionRows] = await Promise.all([
    db.query.resourceTags.findMany({ where: eq(resourceTags.resourceId, row.id) }),
    db.query.permissions.findMany({
      where: and(
        eq(permissions.targetType, 'resource'),
        eq(permissions.targetId, row.id),
        isNull(permissions.deletedAt),
      ),
    }),
  ]);

  return {
    id: row.id,
    vaultId: row.vaultId,
    ownerId: row.ownerId,
    name: row.name,
    // ADR-004 GET /resources/{id}: when metadataEncrypted, plaintext
    // metadata fields are absent — only the ciphertext is ever returned.
    username: row.metadataEncrypted ? null : row.username,
    uri: row.metadataEncrypted ? null : row.uri,
    description: row.metadataEncrypted ? null : row.description,
    type: row.type,
    secretCiphertext: bufferToB64(row.secretCiphertext)!,
    secretIv: bufferToB64(row.secretIv)!,
    secretTag: bufferToB64(row.secretTag)!,
    metadataEncrypted: row.metadataEncrypted,
    metadataCiphertext: row.metadataEncrypted ? bufferToB64(row.metadataCiphertext) : null,
    metadataIv: row.metadataEncrypted ? bufferToB64(row.metadataIv) : null,
    metadataTag: row.metadataEncrypted ? bufferToB64(row.metadataTag) : null,
    favorite: row.favorite,
    folderId: row.folderId,
    tagIds: tagRows.map((t) => t.tagId),
    permissionIds: permissionRows.map((p) => p.id),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deleted: row.deletedAt !== null,
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Fetch a non-deleted resource by id and enforce the required permission
 * level on it (BE-003f, ADR-003 §6.1-6.2). Deliberately NOT scoped to the
 * caller's own vault — see the module docblock.
 */
async function requireResourceAccess(userId: string, resourceId: string, required: PermissionLevel) {
  const resource = await db.query.resources.findFirst({
    where: and(eq(resources.id, resourceId), isNull(resources.deletedAt)),
  });
  if (!resource) {
    throw httpError(404, 'Resource not found');
  }
  await requirePermission({ db, userId, targetType: 'resource', targetId: resourceId }, required);
  return resource;
}

/**
 * Build the WHERE fragment for `filter[search]=<term>` (BE-003h, ADR-004
 * `filter[]` param): a case-insensitive (SQLite LIKE's default ASCII
 * behavior) substring match across name/username/uri — the three plaintext
 * metadata fields named in the task's acceptance criterion.
 *
 * `description` is deliberately excluded: the acceptance criterion names
 * only name/username/uri, and description is the field most likely to
 * carry longer free-text notes a user wouldn't expect a "search" box to
 * scan by default.
 *
 * When `metadataEncrypted` is true, username/uri are never persisted as
 * plaintext (AR-2) — they're simply NULL in the DB, so LIKE naturally
 * can't match them. Only `name` (always plaintext, required) is
 * searchable for such resources. This is an intentional consequence of
 * never decrypting server-side, not a bug: an encrypted resource is only
 * findable by its name.
 *
 * The literal `%`, `_`, and `\` in the caller's term are escaped so a
 * search for e.g. "100%" matches that literal text rather than being
 * interpreted as SQL LIKE wildcards.
 */
function buildSearchCondition(term: string) {
  const pattern = `%${escapeLikeTerm(term)}%`;
  return or(
    sql`${resources.name} LIKE ${pattern} ESCAPE '\\'`,
    sql`${resources.username} LIKE ${pattern} ESCAPE '\\'`,
    sql`${resources.uri} LIKE ${pattern} ESCAPE '\\'`,
  );
}

/**
 * Escape `%`, `_`, and `\` in a raw search term so it can be embedded in a
 * `LIKE '%<term>%' ESCAPE '\\'` pattern as literal text (BE-003h/BE-003i).
 * Exported (BE-003i) for direct unit coverage of this security-relevant
 * escaping logic, independent of `buildSearchCondition`'s SQL-building
 * (which needs a live DB/query builder to assert against meaningfully) and
 * independent of the full HTTP integration tests that already exercise it
 * end-to-end.
 */
export function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** The envelope field a malformed tag filter is reported on (t_6c134a63). */
export const TAG_FILTER_FIELD = '/filter[tag]';

/**
 * Read the `tag` clause(s) of a list query (t_6c134a63, ADR-004
 * `filter[tag]`). Returns the tag id, or null when no tag filter was sent.
 *
 * 400 on `/filter[tag]` when the value is not a canonical lowercase UUID v4
 * (the only form a tag id is ever serialized in — tags.ts uses
 * `crypto.randomUUID()`), including an empty value, or when more than one tag
 * clause is sent: a single tag is supported, and guessing AND vs OR for
 * several would be a contract decision. The message is fixed and never
 * echoes the submitted value.
 *
 * Exported for unit coverage of the validation independent of the HTTP path.
 */
export function parseTagFilter(clauses: ReadonlyArray<{ field: string; value: string }>): string | null {
  const tagClauses = clauses.filter((c) => c.field === 'tag');
  if (tagClauses.length === 0) return null;
  if (tagClauses.length > 1) {
    throw badRequest({ field: TAG_FILTER_FIELD, message: 'only one tag filter is supported' });
  }
  const value = tagClauses[0]!.value;
  if (!UUID_V4_CANONICAL.test(value)) {
    throw badRequest({ field: TAG_FILTER_FIELD, message: 'must be a canonical lowercase UUID v4' });
  }
  return value;
}

/**
 * WHERE fragment for `filter[tag]=<tagId>` (t_6c134a63): the resource carries
 * the tag through `resource_tags`, AND the tag itself belongs to the caller's
 * vault and is not soft-deleted.
 *
 * The outer query is already scoped to the caller's vault, so another user's
 * tag can only match resources it is attached to — which are in that user's
 * vault — and the list is empty. Checking `tags.vault_id` here as well keeps
 * that true even if a junction row ever pointed across vaults (validateTagIds
 * prevents it on write). Either way the answer for a foreign tag is the same
 * 200 + empty list as for an unknown id: nothing tells the caller whether the
 * id exists. Parameterized throughout (drizzle binds `tagId`/`vaultId`).
 */
function buildTagCondition(vaultId: string, tagId: string) {
  return inArray(
    resources.id,
    db
      .select({ id: resourceTags.resourceId })
      .from(resourceTags)
      .innerJoin(tags, eq(tags.id, resourceTags.tagId))
      .where(and(eq(resourceTags.tagId, tagId), eq(tags.vaultId, vaultId), isNull(tags.deletedAt))),
  );
}

/** folderId, if provided, must name a non-deleted folder in the caller's vault. */
async function validateFolderId(vaultId: string, folderId: string): Promise<void> {
  const folder = await db.query.folders.findFirst({
    where: and(eq(folders.id, folderId), isNull(folders.deletedAt)),
  });
  if (!folder || folder.vaultId !== vaultId) {
    throw httpError(400, 'folderId does not name an existing folder in this vault');
  }
}

/** Every tagId, if any, must name a non-deleted tag in the caller's vault. */
async function validateTagIds(vaultId: string, tagIds: string[]): Promise<void> {
  if (tagIds.length === 0) return;
  const rows = await db.query.tags.findMany({
    where: and(inArray(tags.id, tagIds), isNull(tags.deletedAt)),
  });
  const found = new Set(rows.filter((t) => t.vaultId === vaultId).map((t) => t.id));
  const missing = tagIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw httpError(400, `tagIds do not all name existing tags in this vault: ${missing.join(', ')}`);
  }
}

/** Replace a resource's tag associations with exactly `tagIds`. */
async function setResourceTags(resourceId: string, tagIds: string[]): Promise<void> {
  await db.delete(resourceTags).where(eq(resourceTags.resourceId, resourceId));
  if (tagIds.length > 0) {
    await db.insert(resourceTags).values(tagIds.map((tagId) => ({ resourceId, tagId })));
  }
}

const METADATA_SCHEMA_PROPS = {
  name: { type: 'string', minLength: 1 },
  username: { type: ['string', 'null'] },
  uri: { type: ['string', 'null'] },
  description: { type: ['string', 'null'] },
  type: { type: 'string', enum: RESOURCE_TYPES as unknown as string[] },
  secretCiphertext: { type: 'string' },
  secretIv: { type: 'string' },
  secretTag: { type: 'string' },
  metadataEncrypted: { type: 'boolean' },
  metadataCiphertext: { type: ['string', 'null'] },
  metadataIv: { type: ['string', 'null'] },
  metadataTag: { type: ['string', 'null'] },
  favorite: { type: 'boolean' },
  folderId: { type: ['string', 'null'] },
  tagIds: { type: 'array', items: { type: 'string' } },
} as const;

// ─── ADR-010 §5/§9/§10 helpers (BE-RES-2) ───────────────────────────────────

/** A 400 that flows through the global error handler exactly like an Ajv
 * validation failure: ADR-004 envelope, `field` = the offending field. */
function badRequest(error: ResourceBodyError): FastifyError {
  const err = new Error('Invalid resource body') as FastifyError & { validation?: unknown };
  err.statusCode = 400;
  err.code = 'FST_ERR_VALIDATION';
  err.validation = [
    { keyword: 'adr-010', schemaPath: '', params: {}, instancePath: error.field, message: error.message },
  ];
  return err;
}

/** Secret fields decoded once by the preValidation hook, read by the handler. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const decodedSecrets = new WeakMap<FastifyRequest, DecodedSecretFields>();

function secretsOf(request: FastifyRequest): DecodedSecretFields {
  return decodedSecrets.get(request) ?? {};
}

/** Same 409 whatever vault holds the id: no field value, no owner, no hint
 * whether the id is the caller's own (ADR-010 §5, AC1). */
function idConflict(): FastifyError {
  return httpError(409, 'resource id already exists', '/id');
}

/**
 * ADR-010 §10 / SEC-001 D4: a reused IV under the vault key is rejected and
 * logged as a security event. The log line carries ids and the operation
 * only — never the IV, ciphertext, tag or any other body value (AR-2).
 */
function ivReuse(
  request: FastifyRequest,
  ctx: { operation: 'create' | 'update'; userId: string; vaultId: string; resourceId: string },
): FastifyError {
  request.log.warn(
    { securityEvent: 'resource_secret_iv_reuse', ...ctx },
    'security event: resource secret IV reuse rejected (ADR-010 §10)',
  );
  return httpError(409, 'secretIv already used in this vault', '/secretIv');
}

/** True when `iv` is already stored for ANY resource of `vaultId`, deleted or
 * not, the resource being edited included (re-encryption needs a fresh IV,
 * ADR-010 §2). Must run inside the write transaction. */
function ivTaken(tx: Tx, vaultId: string, iv: Buffer): boolean {
  const hit = tx
    .select({ id: resources.id })
    .from(resources)
    .where(and(eq(resources.vaultId, vaultId), eq(resources.secretIv, iv)))
    .get();
  return hit !== undefined;
}

// ─── Plugin ─────────────────────────────────────────────────────────────────

export function resourcesPlugin(server: FastifyInstance): void {
  queryPreHandler(server);

  // ── GET /resources ──────────────────────────────────────────────────────
  server.get(
    '/resources',
    { config: { operationId: 'ListResources' } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { userId } = await requireActiveSession(request);
      const vault = await requireOwnVault(userId);

      const q = request.queryParsed;
      const includeDeleted = (request.query as { include_deleted?: string } | undefined)
        ?.include_deleted === 'true';

      // BE-003h: `filter[search]=<term>` / `filter[]=search:<term>` —
      // case-insensitive substring search across name/username/uri.
      const searchClause = q.filters.clauses.find((c) => c.field === 'search');
      // t_6c134a63: `filter[tag]=<tagId>` / `filter[]=tag:<tagId>` — validated
      // before any query runs (400 on /filter[tag]), then ANDed below.
      const tagId = parseTagFilter(q.filters.clauses);

      const conditions = [eq(resources.vaultId, vault.id)];
      if (!includeDeleted) conditions.push(isNull(resources.deletedAt));
      if (searchClause) conditions.push(buildSearchCondition(searchClause.value)!);
      if (tagId !== null) conditions.push(buildTagCondition(vault.id, tagId));

      const rows = await db.query.resources.findMany({
        where: and(...conditions),
        // t_86bf8a0d / ADR-004 listResources: default order is
        // `name COLLATE NOCASE ASC, id ASC` — a total order, so limit/offset
        // pages are stable and a re-encrypted secret (fresh IV, ADR-010 §2)
        // no longer moves the row. Without it SQLite scans the
        // uq_resources_vault_secret_iv index and returns rows in IV order.
        orderBy: [sql`${resources.name} COLLATE NOCASE ASC`, asc(resources.id)],
        limit: q.pagination.limit,
        offset: q.pagination.offset,
      });

      return reply.code(200).send({
        data: await Promise.all(rows.map(toDTO)),
        pagination: { page: q.pagination.page, perPage: q.pagination.perPage },
      });
    },
  );

  // ── GET /resources/:id ──────────────────────────────────────────────────
  server.get<{ Params: { id: string } }>(
    '/resources/:id',
    { config: { operationId: 'GetResource' } },
    async (request, reply) => {
      const { userId } = await requireActiveSession(request);
      const resource = await requireResourceAccess(userId, request.params.id, 'read');
      return reply.code(200).send(await toDTO(resource));
    },
  );

  // ── POST /resources ─────────────────────────────────────────────────────
  server.post<{ Body: CreateResourceBody }>(
    '/resources',
    {
      config: { operationId: 'CreateResource' },
      schema: {
        body: {
          type: 'object',
          required: ['id', 'name', 'type', 'secretCiphertext', 'secretIv', 'secretTag'],
          properties: { id: { type: 'string' }, vaultId: { type: 'string' }, ...METADATA_SCHEMA_PROPS },
        },
      },
      // ADR-010 §5 + §9 on the raw body, before Ajv coercion (resource-body.ts).
      preValidation: async (request) => {
        const idError = resourceIdError(request.body);
        if (idError) throw badRequest(idError);
        const secrets = validateSecretFields(request.body, 'create');
        if (!secrets.ok) throw badRequest(secrets.error);
        decodedSecrets.set(request, secrets.value);
      },
    },
    async (request, reply) => {
      const { userId } = await requireActiveSession(request);
      const vault = await requireOwnVault(userId);

      // Never trust a client-supplied vaultId for tenant scoping — same
      // rule as BE-003d (folders).
      if (request.body.vaultId && request.body.vaultId !== vault.id) {
        throw httpError(403, "vaultId does not match the authenticated user's vault");
      }

      const body = request.body;
      const metadataEncrypted = body.metadataEncrypted ?? false;
      if (metadataEncrypted && (!body.metadataCiphertext || !body.metadataIv || !body.metadataTag)) {
        throw httpError(
          400,
          'metadataCiphertext, metadataIv, and metadataTag are required when metadataEncrypted is true',
        );
      }

      const folderId = body.folderId ?? null;
      if (folderId !== null) {
        await validateFolderId(vault.id, folderId);
      }
      const tagIds = body.tagIds ?? [];
      await validateTagIds(vault.id, tagIds);

      // ADR-010 §5: the id is the client's, stored as sent — the server never
      // replaces it (the client already bound it into the secret's AAD, §4).
      const id = body.id;
      const secret = secretsOf(request);
      const now = new Date();
      const values: typeof resources.$inferInsert = {
        id,
        vaultId: vault.id,
        ownerId: userId,
        name: body.name,
        // Plaintext metadata is only ever stored when NOT opting into
        // per-resource metadata encryption (ADR-003 §3.3 note).
        username: metadataEncrypted ? null : (body.username ?? null),
        uri: metadataEncrypted ? null : (body.uri ?? null),
        description: metadataEncrypted ? null : (body.description ?? null),
        type: body.type,
        secretCiphertext: secret.secretCiphertext!,
        secretIv: secret.secretIv!,
        secretTag: secret.secretTag!,
        metadataEncrypted,
        metadataCiphertext: metadataEncrypted
          ? b64ToBuffer(body.metadataCiphertext!, 'metadataCiphertext')
          : null,
        metadataIv: metadataEncrypted ? b64ToBuffer(body.metadataIv!, 'metadataIv') : null,
        metadataTag: metadataEncrypted ? b64ToBuffer(body.metadataTag!, 'metadataTag') : null,
        favorite: body.favorite ?? false,
        folderId,
        createdAt: now,
        updatedAt: now,
      };

      // Checks + insert in one IMMEDIATE transaction: the write lock is taken
      // up front, so two concurrent creates cannot both pass the checks. The
      // primary key and uq_resources_vault_secret_iv stay the DB-level
      // invariant underneath.
      //  1. id present ANYWHERE (any vault, deleted or not) → 409, identical
      //     for every owner, so it reveals nothing about another vault (§5).
      //     Checked first so that a client retrying the same create after a
      //     lost response gets this plain conflict, not an IV-reuse alarm.
      //  2. IV reuse in the caller's own vault → 409 + security event (§10).
      const outcome = db.transaction(
        (tx) => {
          const existing = tx.select({ id: resources.id }).from(resources).where(eq(resources.id, id)).get();
          if (existing) return 'id-conflict' as const;
          if (ivTaken(tx, vault.id, values.secretIv as Buffer)) return 'iv-reuse' as const;
          tx.insert(resources).values(values).run();
          return 'created' as const;
        },
        { behavior: 'immediate' },
      );
      if (outcome === 'id-conflict') throw idConflict();
      if (outcome === 'iv-reuse') {
        throw ivReuse(request, { operation: 'create', userId, vaultId: vault.id, resourceId: id });
      }

      if (tagIds.length > 0) {
        await setResourceTags(id, tagIds);
      }

      // BE-003g: propagate the destination folder's permissionMask, if
      // any, "where possible" (the creator is always Owner of a resource
      // they just created, so this always applies when folderId is set
      // and the folder carries a mask).
      await applyFolderPermissionMask(db, id, folderId, userId);

      const created = await db.query.resources.findFirst({ where: eq(resources.id, id) });
      return reply.code(201).send(await toDTO(created!));
    },
  );

  // ── PATCH /resources/:id ────────────────────────────────────────────────
  server.patch<{ Params: { id: string }; Body: UpdateResourceBody }>(
    '/resources/:id',
    {
      config: { operationId: 'UpdateResource' },
      schema: {
        body: { type: 'object', properties: { ...METADATA_SCHEMA_PROPS } },
      },
      // ADR-010 §9 on the raw body: only the secret fields present are checked.
      preValidation: async (request) => {
        const secrets = validateSecretFields(request.body, 'update');
        if (!secrets.ok) throw badRequest(secrets.error);
        decodedSecrets.set(request, secrets.value);
      },
    },
    async (request, reply) => {
      const { userId } = await requireActiveSession(request);
      const resource = await requireResourceAccess(userId, request.params.id, 'update');

      // Scoped to the RESOURCE's own vault, not the caller's — see
      // folders.ts's PATCH handler for the same reasoning.
      const body = request.body;
      if (body.folderId !== undefined && body.folderId !== null) {
        await validateFolderId(resource.vaultId, body.folderId);
      }
      if (body.tagIds !== undefined) {
        await validateTagIds(resource.vaultId, body.tagIds);
      }

      // Effective metadataEncrypted after this update (may be unchanged).
      const metadataEncrypted = body.metadataEncrypted ?? resource.metadataEncrypted;
      if (body.metadataEncrypted === true) {
        const hasCiphertext = body.metadataCiphertext ?? bufferToB64(resource.metadataCiphertext);
        const hasIv = body.metadataIv ?? bufferToB64(resource.metadataIv);
        const hasTag = body.metadataTag ?? bufferToB64(resource.metadataTag);
        if (!hasCiphertext || !hasIv || !hasTag) {
          throw httpError(
            400,
            'metadataCiphertext, metadataIv, and metadataTag are required when metadataEncrypted is true',
          );
        }
      }

      const updates: Partial<typeof resources.$inferInsert> = { updatedAt: new Date() };
      if (body.name !== undefined) updates.name = body.name;
      if (body.type !== undefined) updates.type = body.type;
      if (body.favorite !== undefined) updates.favorite = body.favorite;
      if (body.folderId !== undefined) updates.folderId = body.folderId;
      const secret = secretsOf(request);
      if (secret.secretCiphertext) updates.secretCiphertext = secret.secretCiphertext;
      if (secret.secretIv) updates.secretIv = secret.secretIv;
      if (secret.secretTag) updates.secretTag = secret.secretTag;

      if (body.metadataEncrypted !== undefined) updates.metadataEncrypted = metadataEncrypted;
      if (metadataEncrypted) {
        if (body.metadataCiphertext !== undefined) {
          updates.metadataCiphertext = b64ToBuffer(body.metadataCiphertext!, 'metadataCiphertext');
        }
        if (body.metadataIv !== undefined) {
          updates.metadataIv = b64ToBuffer(body.metadataIv!, 'metadataIv');
        }
        if (body.metadataTag !== undefined) {
          updates.metadataTag = b64ToBuffer(body.metadataTag!, 'metadataTag');
        }
        // Encryption is on — plaintext fields are never persisted.
        if (body.username !== undefined) updates.username = null;
        if (body.uri !== undefined) updates.uri = null;
        if (body.description !== undefined) updates.description = null;
      } else {
        if (body.username !== undefined) updates.username = body.username;
        if (body.uri !== undefined) updates.uri = body.uri;
        if (body.description !== undefined) updates.description = body.description;
        // Turning encryption off clears the now-stale ciphertext.
        if (body.metadataEncrypted === false) {
          updates.metadataCiphertext = null;
          updates.metadataIv = null;
          updates.metadataTag = null;
        }
      }

      // ADR-010 §10: a new secretIv must not already be stored in the
      // resource's vault — this resource's own current IV included, since a
      // re-encryption always draws a fresh IV (§2). Check + update share one
      // IMMEDIATE transaction, like the create path.
      const newIv = secret.secretIv;
      const outcome = db.transaction(
        (tx) => {
          if (newIv && ivTaken(tx, resource.vaultId, newIv)) return 'iv-reuse' as const;
          tx.update(resources).set(updates).where(eq(resources.id, resource.id)).run();
          return 'updated' as const;
        },
        { behavior: 'immediate' },
      );
      if (outcome === 'iv-reuse') {
        throw ivReuse(request, {
          operation: 'update',
          userId,
          vaultId: resource.vaultId,
          resourceId: resource.id,
        });
      }

      if (body.tagIds !== undefined) {
        await setResourceTags(resource.id, body.tagIds);
      }

      // BE-003g: moving a resource into a folder propagates that folder's
      // permissionMask, "where possible" (only when this user has Owner
      // on the resource — applyFolderPermissionMask enforces that check).
      if (body.folderId !== undefined && body.folderId !== null) {
        await applyFolderPermissionMask(db, resource.id, body.folderId, userId);
      }

      const updated = await db.query.resources.findFirst({ where: eq(resources.id, resource.id) });
      return reply.code(200).send(await toDTO(updated!));
    },
  );

  // ── DELETE /resources/:id ───────────────────────────────────────────────
  server.delete<{ Params: { id: string } }>(
    '/resources/:id',
    { config: { operationId: 'DeleteResource' } },
    async (request, reply) => {
      const { userId } = await requireActiveSession(request);
      // Update+ per ADR-003 §6.2 point 7 — Owner is not required to delete.
      const resource = await requireResourceAccess(userId, request.params.id, 'update');

      const now = new Date();
      await db
        .update(resources)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(resources.id, resource.id));

      const deleted = await db.query.resources.findFirst({ where: eq(resources.id, resource.id) });
      return reply.code(200).send(await toDTO(deleted!));
    },
  );
}
