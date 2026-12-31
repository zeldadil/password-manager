// QA probe t_453ff67f — one candidate per line; EXPECT tag in trailing comment
import a1 from '@password-manager/crypto' // EXPECT-ERR root
import a2 from 'argon2' // EXPECT-ERR argon2
export * from '@password-manager/crypto' // EXPECT-ERR export-all root
import '@password-manager/crypto' // EXPECT-ERR side-effect root
import a5 from '@password-manager/crypto/' // EXPECT-ERR trailing slash
import a6 from '@password-manager/crypto/client/../index' // EXPECT-ERR traversal via client
import a7 from '@password-manager/crypto/client/x' // EXPECT-ERR deeper under client
import a8 from '../../../packages/crypto' // EXPECT-ERR relative pkg dir (main=root)
import a9 from '../../../packages/crypto/' // EXPECT-ERR relative pkg dir slash
import a10 from '../../../../packages/crypto/src/index.ts' // EXPECT-ERR relative src
import a11 from '/home/x/packages/crypto/src/index' // EXPECT-ERR absolute
import a12 from '@password-manager/crypto/src/index' // EXPECT-ERR src subpath
import type { T13 } from '@password-manager/crypto' // EXPECT-ERR type-only root
import a14 from 'argon2/lib/binding' // EXPECT-ERR argon2 subpath
import a15 from '@password-manager/crypto/kdf-params/../index' // EXPECT-ERR traversal via kdf-params
export const d16 = () => import('@password-manager/crypto') // EXPECT-ERR dyn root
export const d17 = () => import('@password-manager/crypto/') // EXPECT-ERR dyn trailing slash
export const d18 = () => import('../../../packages/crypto') // EXPECT-ERR dyn relative pkg
export const d19 = () => import(`@password-manager/crypto`) // EXPECT-ERR dyn template literal
export const d20 = () => import('@password-manager/crypto/client/../index') // EXPECT-ERR dyn traversal
export const d21 = () => import('argon2/x') // EXPECT-ERR dyn argon2 sub
import a22 from '@PASSWORD-MANAGER/crypto' // INFO case variant (unresolvable anyway)
// allowed
import o1 from '@password-manager/crypto/client' // EXPECT-OK client
import o2 from '@password-manager/crypto/kdf-params' // EXPECT-OK kdf-params
import o3 from 'argon2-browser' // EXPECT-OK argon2-browser
import o4 from 'argon2-browser/dist/argon2.wasm?url' // EXPECT-OK argon2-browser asset
import o5 from '@password-manager/crypto-extra' // EXPECT-OK unrelated pkg prefix
import o6 from './argon2Readiness' // EXPECT-OK local file named argon2*
export const k1 = () => import('@password-manager/crypto/client') // EXPECT-OK dyn client
export const k2 = () => import('@password-manager/crypto/kdf-params') // EXPECT-OK dyn kdf
export const k3 = () => import('argon2-browser') // EXPECT-OK dyn argon2-browser
export const k4 = () => import('@password-manager/crypto/clientx') // EXPECT-ERR dyn clientx (lookahead)
import o7 from '@password-manager/crypto/clientx' // EXPECT-ERR clientx
import o8 from '@password-manager/crypto/client.ts' // EXPECT-ERR client.ts
