#!/usr/bin/env bash
# Mutation checks for BE-OPB-3. Each mutant must make the register tests FAIL.
cd "$1" || exit 2
F=src/auth/register.ts
B=src/auth/register-body.ts
cp $B "$TMPDIR/_body.bak"
cp $F "$TMPDIR/_reg.bak"
run() {
  local name="$1"
  if npx vitest run tests/auth/register.test.ts tests/auth/register-body.unit.test.ts >/dev/null 2>&1; then
    echo "SURVIVED: $name"
  else
    echo "killed:   $name"
  fi
  cp "$TMPDIR/_reg.bak" $F; cp "$TMPDIR/_body.bak" $B
}
sed -i "s|createHmac('sha256', serverSalt).update(input.authProof).digest()|createHash('sha256').update(input.authProof).digest()|; s|import { createHmac, randomBytes, randomUUID }|import { createHash, createHmac, randomBytes, randomUUID }|" $F; run "plain SHA-256 instead of HMAC"
sed -i "s|createHmac('sha256', serverSalt).update(input.authProof).digest()|createHmac('sha256', input.authProof).update(serverSalt).digest()|" $F; run "swapped HMAC key/message"
sed -i "s|randomBytes(SERVER_SALT_BYTES)|Buffer.alloc(SERVER_SALT_BYTES, 7)|" $F; run "constant serverSalt"
sed -i "s|export const SERVER_SALT_BYTES = 32;|export const SERVER_SALT_BYTES = 16;|" $F; run "16-byte serverSalt"
sed -i "s|              verifierHash,|              verifierHash: Buffer.from(input.authProof),|; s|      input.authProof.fill(0);||" $F; run "store authProof as verifierHash"
sed -i "s|      const result = validateRegisterBody(request.body);|      request.log.info({ body: request.body }, 'register');\n      const result = validateRegisterBody(request.body);|" $F; run "log the request body"
sed -i "s|          if (disallowed) throw badRequest(disallowed);||" $F; sed -i "s|  const disallowed = disallowedFieldError(raw);|  const disallowed = null as RegisterValidationError \| null;|" $B; run "no password/unknown-field rejection"
sed -i "s|    if (kdfParams\[key\] !== want) {|    if (kdfParams[key] != want) {|" $B; run "loose kdfParams equality"
sed -i "s|  if (decoded.toString('base64') !== value) return null;||" $B; run "no canonical round-trip"
sed -i "s|  vaultKeyIv: 12,|  vaultKeyIv: 16,|" $B; run "iv size 16"
sed -i "s|        if (isUniqueViolation(err)) {|        if (false) {|" $F; run "race -> 500"
sed -i "s|      if (existingEmail) return conflict(reply, 'A user with this email already exists');||" $F; run "no email pre-check (constraint still 409)"
sed -i "s|            additionalProperties: false,||; s|      return reply.code(201).send({ id, email, username, kdfParams: { ...KDF_PARAMS } });|      return reply.code(201).send({ id, email, username, kdfParams: { ...KDF_PARAMS }, serverSalt: serverSalt.toString('base64') });|; s|              kdfParams: kdfParamsSchema,|              kdfParams: kdfParamsSchema, serverSalt: { type: 'string' },|" $F; run "serverSalt leaked in 201"
