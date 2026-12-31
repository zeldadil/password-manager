/* eslint-disable @typescript-eslint/no-unused-vars */
declare const x: string
import * as f01 from '../../../packages/crypto' // F L3 static reldir
import * as f02 from '../../../packages/crypto/' // F L4 static reldir slash
export const f03 = () => import('../../../packages/crypto') // F L5 dyn reldir
export const f04 = () => import(`@password-manager/crypto`) // F L6 tpl root
export const f05 = () => import(`@password-manager/crypto/${x}`) // F L7 tpl expr root prefix
export const f06 = () => import(`argon2/${x}`) // F L8 tpl expr argon2 prefix
export const f07 = () => import(`../../../packages/crypto/${x}`) // F L9 tpl expr reldir prefix
export const f08 = () => import('@password-manager/crypto') // F L10 dyn root
export const f09 = () => import(`argon2`) // F L11 tpl argon2
export const f10 = () => import('@password-manager/crypto/clientx') // F L12 dyn clientx
import * as a01 from '@password-manager/crypto/client' // A L13
export const a02 = () => import('@password-manager/crypto/client') // A L14
export const a03 = () => import(`@password-manager/crypto/client`) // A L15
export const a04 = () => import(`@password-manager/crypto/kdf-params`) // A L16
export const a05 = () => import(`./locales/${x}.ts`) // A L17
export const a06 = () => import('argon2-browser') // A L18
export const a07 = () => import(`argon2-browser/${x}`) // A L19
import * as a08 from '@password-manager/crypto/kdf-params' // A L20
