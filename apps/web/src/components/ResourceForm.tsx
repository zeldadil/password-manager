/** @license
 * Create / edit resource form — FE-003e (t_59303b60).
 *
 * Fields: name (required), username, URI, description, folder (select, tree
 * paths), tags (multi-select as a checkbox group), resource type (select), and
 * the password, which the password generator (FE-003f) can fill through its
 * `onFill(password)` callback.
 *
 * Validation (architect decision on t_59303b60, 2026-12-30): on create, the
 * name (trimmed) and the password (not trimmed) must be non-empty; both are
 * checked before any request and flagged on their field. On edit, an empty
 * password field keeps the stored secret: only the metadata is sent.
 *
 * Saving (FE-003i, t_c7258993): create waits for the server on the form, since
 * its idempotent retry (same id after an unconfirmed save) needs the form and
 * the typed password. Edit is optimistic: once the PATCH body is ready (a new
 * password already encrypted, see below), the vault shows the change at once,
 * the form returns to /vault, and `api/optimisticEdit.ts` finishes the PATCH,
 * rolling back with a notice on /vault if the API rejects it. Errors found
 * before that point (decryption, encryption, the stored-secret GET) stay on
 * the form.
 *
 * Crypto and wire contract: see `api/resources.ts`. In short, the password is
 * encrypted client-side with the ADR-010 primitives under the session's vault
 * key, bound to a client-generated id; this file never calls AES-GCM.
 *
 * Secret lifetime (SEC-001, AR-2):
 *  - The password lives in this component's state only: never in Web Storage,
 *    the query cache, a log line, the URL or navigation state. It is dropped as
 *    soon as the session's vault key changes (lock, sign-out, expiry) and when
 *    the form unmounts.
 *  - In edit mode the stored password is never decrypted for display: the field
 *    takes a NEW password only. The stored secret is decrypted at save time,
 *    and only to keep its other keys when re-encrypting (ADR-010 §6).
 *  - The edit query caches the plaintext metadata only; the secret triple is
 *    stripped before it reaches the cache.
 *  - A JavaScript string cannot be zeroed (SEC-001 D6); this component promises
 *    no more than dropping its references.
 *
 * Authorization stays on the server: a 403/404 is shown, never predicted.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RESOURCE_SECRET_DECRYPTION_FAILED } from '@password-manager/crypto/client'
import { ApiError } from '../api/errors'
import { folderPaths, listFolders } from '../api/folders'
import { startOptimisticEdit } from '../api/optimisticEdit'
import {
  DELETE_MESSAGES,
  canDeleteResource,
  deleteResource,
  forgetDeletedResource,
} from '../api/resourceDelete'
import {
  RESOURCE_TYPES,
  createResource,
  isResourceId,
  listAll,
  prepareResourceUpdate,
  resourcePath,
  sendResourceUpdate,
  type ResourceDto,
  type ResourceFormValues,
  type ResourceTypeId,
} from '../api/resources'
import { useSession } from '../auth/SessionProvider'
import { useSessionRequest } from '../auth/useSessionRequest'
import { RESOURCE_FORM_FOLDERS_KEY } from '../hooks/useFolders'
import { useResourceSaveStore } from '../stores/resourceSaveStore'
import DeleteResourceDialog from './DeleteResourceDialog'
import PasswordGeneratorPanel from './PasswordGeneratorPanel'
import './ResourceForm.css'

export const FORM_MESSAGES = Object.freeze({
  nameRequired: 'Enter a name.',
  passwordRequired: 'Enter a password, or generate one.',
  noKey: 'Unlock your vault to save a password.',
  keepPassword: 'Leave empty to keep the current password.',
  noTags: 'No tags yet. Create tags on the Tags page.',
  foldersFailed: 'Could not load the folders.',
  tagsFailed: 'Could not load the tags.',
  unconfirmed: 'The save could not be confirmed. Try again; retrying is safe.',
  recovered: 'An earlier attempt had already saved this resource. Check its details below.',
  rejected: 'The server rejected these values. Check the fields and try again.',
  forbidden: 'You do not have permission to change this resource.',
  gone: 'This resource no longer exists.',
  failed: 'Could not save the resource. Try again.',
  decrypt: 'Could not decrypt the current password, so it was not replaced. Nothing was saved.',
  encrypt: 'Could not encrypt the password. Nothing was saved.',
  notFound: 'Resource not found.',
  loadFailed: 'Could not load this resource.',
})

const EMPTY_VALUES: ResourceFormValues = {
  name: '',
  username: '',
  uri: '',
  description: '',
  type: 'username-password-uri',
  folderId: null,
  tagIds: [],
}

interface TagItem {
  id: string
  name: string
}

function isResourceType(value: string): value is ResourceTypeId {
  return RESOURCE_TYPES.some((t) => t.value === value)
}

/** Plaintext metadata only: the secret triple never reaches the query cache. */
function toFormValues(dto: ResourceDto): ResourceFormValues {
  return {
    name: dto.name,
    username: dto.username ?? '',
    uri: dto.uri ?? '',
    description: dto.description ?? '',
    type: isResourceType(dto.type) ? dto.type : EMPTY_VALUES.type,
    folderId: dto.folderId ?? null,
    tagIds: [...(dto.tagIds ?? [])],
  }
}

type SaveFailure = { field: 'name' } | { message: string }

function describeSaveError(error: unknown, isCreate: boolean): SaveFailure {
  if (!(error instanceof ApiError)) {
    const decrypt = error instanceof Error && error.message === RESOURCE_SECRET_DECRYPTION_FAILED
    return { message: decrypt ? FORM_MESSAGES.decrypt : FORM_MESSAGES.encrypt }
  }
  const status = error.httpStatus
  if (status === 400 && error.details[0]?.field === '/name') return { field: 'name' }
  if (status === 400) return { message: FORM_MESSAGES.rejected }
  if (status === 403) return { message: FORM_MESSAGES.forbidden }
  if (status === 404 && !isCreate) return { message: FORM_MESSAGES.gone }
  // No reply, a malformed reply or a 5xx: the server may have committed.
  if (error.kind === 'network' || error.kind === 'envelope' || status === 0 || status >= 500) {
    return { message: FORM_MESSAGES.unconfirmed }
  }
  return { message: FORM_MESSAGES.failed }
}

export interface ResourceFormProps {
  /** Id of the resource to edit; omitted to create a new one. */
  resourceId?: string
}

export default function ResourceForm({ resourceId }: ResourceFormProps) {
  const isCreate = resourceId === undefined
  const validId = isCreate || isResourceId(resourceId)
  const { accessToken, vaultKey } = useSession()
  const sessionRequest = useSessionRequest()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const notice = (location.state as { notice?: unknown } | null)?.notice
  const uid = `resource-form-${useId().replace(/:/g, '')}`

  // ── Data: folders, tags, and (edit) the resource's metadata ──────────────
  const enabled = accessToken !== null
  // Folders: its own query, read when the form mounts (a folder created
  // elsewhere since sign-in is offered); folder writes in the app invalidate
  // it (hooks/useFolders.ts, t_37fc5ece).
  const folders = useQuery({
    queryKey: RESOURCE_FORM_FOLDERS_KEY,
    queryFn: () => sessionRequest((c) => listFolders(c)),
    enabled,
    refetchInterval: false,
  })
  const tags = useQuery({
    queryKey: ['resource-form', 'tags'],
    queryFn: () => sessionRequest((c) => listAll<TagItem>(c, '/tags')),
    enabled,
    refetchInterval: false,
  })
  const resource = useQuery({
    queryKey: ['resource-form', 'resource', resourceId],
    queryFn: async () =>
      toFormValues(
        await sessionRequest((c) => c.get<ResourceDto>(resourcePath(resourceId as string))),
      ),
    enabled: enabled && !isCreate && validId,
    refetchInterval: false,
  })

  // ── Form state ───────────────────────────────────────────────────────────
  const [values, setValues] = useState<ResourceFormValues | null>(isCreate ? EMPTY_VALUES : null)
  const initialRef = useRef<ResourceFormValues>(EMPTY_VALUES)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [generatorOpen, setGeneratorOpen] = useState(false)
  const [nameError, setNameError] = useState(false)
  const [passwordError, setPasswordError] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // The id of the resource being created, kept across attempts so a retry
  // after an unconfirmed save cannot create a duplicate (api/resources.ts).
  const createIdRef = useRef('')

  const nameRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)
  const keyRef = useRef<CryptoKey | null>(vaultKey)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    keyRef.current = vaultKey
    // Lock, sign-out, expiry or a new unlock: drop the typed password.
    setPassword('')
    setPasswordError(false)
    setShowPassword(false)
    setGeneratorOpen(false)
  }, [vaultKey])

  // Edit: seed the form once, from the first metadata load.
  useEffect(() => {
    if (!isCreate && values === null && resource.data) {
      initialRef.current = resource.data
      setValues(resource.data)
    }
  }, [isCreate, values, resource.data])

  const update = useCallback(
    <K extends keyof ResourceFormValues>(key: K, value: ResourceFormValues[K]) => {
      setValues((prev) => (prev ? { ...prev, [key]: value } : prev))
    },
    [],
  )

  const toggleTag = useCallback((tagId: string) => {
    setValues((prev) => {
      if (!prev) return prev
      const has = prev.tagIds.includes(tagId)
      return {
        ...prev,
        tagIds: has ? prev.tagIds.filter((t) => t !== tagId) : [...prev.tagIds, tagId],
      }
    })
  }, [])

  const handleFill = useCallback((generated: string) => {
    setPassword(generated)
    if (generated !== '') setPasswordError(false)
    setGeneratorOpen(false)
    passwordRef.current?.focus()
  }, [])

  const options = useMemo(() => folderPaths(folders.data ?? []), [folders.data])
  const sortedTags = useMemo(
    () => [...(tags.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [tags.data],
  )

  const noKey = vaultKey === null
  const needsKey = isCreate || password !== ''

  const handleSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault()
      if (saving || values === null) return
      // Architect decision (t_59303b60, 2026-12-30): a new resource needs a
      // non-empty password. Not trimmed: a password may legitimately be
      // spaces. Without a vault key the field is disabled and the noKey
      // message explains why, so the field is not flagged then.
      const nameMissing = values.name.trim() === ''
      const passwordMissing = isCreate && vaultKey !== null && password === ''
      setNameError(nameMissing)
      setPasswordError(passwordMissing)
      if (nameMissing || passwordMissing) {
        const firstInvalid = nameMissing ? nameRef : passwordRef
        firstInvalid.current?.focus()
        return
      }
      setFormError(null)
      const key = vaultKey
      if (needsKey && !key) {
        setFormError(FORM_MESSAGES.noKey)
        return
      }
      setSaving(true)
      try {
        if (isCreate) {
          if (createIdRef.current === '') createIdRef.current = crypto.randomUUID()
          const result = await sessionRequest((c) =>
            createResource(c, key as CryptoKey, values, password, createIdRef),
          )
          if (!mountedRef.current || keyRef.current !== key) return
          await queryClient.invalidateQueries({ queryKey: ['resources'] })
          if (result.recovered) {
            navigate(`/resources/${result.resource.id}`, {
              replace: true,
              state: { notice: FORM_MESSAGES.recovered },
            })
          } else {
            navigate('/vault')
          }
          return
        }
        const id = resourceId as string
        const prepared = await sessionRequest((c) =>
          prepareResourceUpdate(c, key, id, initialRef.current, values, password),
        )
        // Locked (or re-unlocked) while preparing: the session that asked for
        // this save is over; send nothing.
        if (!mountedRef.current || keyRef.current !== key) return
        if (prepared === null) {
          navigate('/vault')
          return
        }
        // FE-003i: the body is ready (any new password is already encrypted),
        // so the rest needs no plaintext. Show the change at once and go back
        // to the vault; the PATCH finishes in the background and is rolled
        // back, with a notice on /vault, if the API rejects it.
        void startOptimisticEdit({
          queryClient,
          resourceId: id,
          resourceName: initialRef.current.name,
          patch: prepared.metadata,
          send: () => sessionRequest((c) => sendResourceUpdate(c, id, prepared)),
        })
        navigate('/vault')
      } catch (error) {
        if (!mountedRef.current) return
        const failure = describeSaveError(error, isCreate)
        if ('field' in failure) {
          setNameError(true)
          nameRef.current?.focus()
        } else {
          setFormError(failure.message)
        }
      } finally {
        if (mountedRef.current) setSaving(false)
      }
    },
    [
      saving,
      values,
      vaultKey,
      needsKey,
      isCreate,
      sessionRequest,
      password,
      queryClient,
      navigate,
      resourceId,
    ],
  )

  // ── Edit: delete the entry (t_21e1cd4b) ──────────────────────────────────
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const handleConfirmDelete = useCallback(async () => {
    const id = resourceId as string
    // The stored name (what the vault lists), not a rename still being typed.
    const name = initialRef.current.name
    const { generation } = useResourceSaveStore.getState()
    await sessionRequest((c) => deleteResource(c, id))
    // The session that asked for it ended meanwhile: say nothing (SEC-001 D6).
    if (useResourceSaveStore.getState().generation !== generation) return
    useResourceSaveStore.getState().announce(DELETE_MESSAGES.deleted(name))
    if (mountedRef.current) navigate('/vault')
    void forgetDeletedResource(queryClient, id)
  }, [resourceId, sessionRequest, navigate, queryClient])
  const handleCancelDelete = useCallback(() => setConfirmingDelete(false), [])

  // ── Edit: loading / not found / failure ──────────────────────────────────
  if (!validId || (resource.error instanceof ApiError && resource.error.httpStatus === 404)) {
    return (
      <div className="resource-form__state">
        <p>{FORM_MESSAGES.notFound}</p>
        <Link to="/vault">Back to the vault</Link>
      </div>
    )
  }
  if (!isCreate && resource.error) {
    return (
      <div className="resource-form__state" role="alert">
        <p>{FORM_MESSAGES.loadFailed}</p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            resource.refetch().catch(() => {})
          }}
        >
          Retry
        </button>
      </div>
    )
  }
  if (values === null) {
    return (
      <p className="resource-form__state" role="status">
        Loading resource…
      </p>
    )
  }

  const ids = {
    name: `${uid}-name`,
    nameError: `${uid}-name-error`,
    username: `${uid}-username`,
    uri: `${uid}-uri`,
    description: `${uid}-description`,
    type: `${uid}-type`,
    folder: `${uid}-folder`,
    foldersError: `${uid}-folders-error`,
    tagsError: `${uid}-tags-error`,
    password: `${uid}-password`,
    passwordError: `${uid}-password-error`,
    passwordHint: `${uid}-password-hint`,
    generator: `${uid}-generator`,
    noKey: `${uid}-nokey`,
  }
  const currentFolderMissing =
    values.folderId !== null && folders.isSuccess && !options.some((o) => o.id === values.folderId)

  return (
    <form className="resource-form" noValidate onSubmit={handleSubmit} aria-busy={saving}>
      {typeof notice === 'string' && notice !== '' ? (
        <p className="resource-form__notice" role="status">
          {notice}
        </p>
      ) : null}

      <div className="field">
        <label className="field__label" htmlFor={ids.name}>
          Name <span aria-hidden="true">*</span>
        </label>
        <input
          ref={nameRef}
          id={ids.name}
          className="input"
          type="text"
          required
          autoComplete="off"
          value={values.name}
          onChange={(e) => {
            update('name', e.target.value)
            if (nameError && e.target.value.trim() !== '') setNameError(false)
          }}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? ids.nameError : undefined}
        />
        {nameError ? (
          <p id={ids.nameError} className="field__error">
            {FORM_MESSAGES.nameRequired}
          </p>
        ) : null}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={ids.username}>
          Username
        </label>
        <input
          id={ids.username}
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={values.username}
          onChange={(e) => update('username', e.target.value)}
        />
      </div>

      <div className="field">
        <label className="field__label" htmlFor={ids.uri}>
          URI
        </label>
        <input
          id={ids.uri}
          className="input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={values.uri}
          onChange={(e) => update('uri', e.target.value)}
        />
      </div>

      <div className="field">
        <label className="field__label" htmlFor={ids.password}>
          {isCreate ? (
            <>
              Password <span aria-hidden="true">*</span>
            </>
          ) : (
            'New password'
          )}
        </label>
        <div className="resource-form__password field__row">
          <input
            ref={passwordRef}
            id={ids.password}
            className="input input--mono resource-form__secret"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            translate="no"
            value={password}
            disabled={noKey}
            required={isCreate}
            onChange={(e) => {
              setPassword(e.target.value)
              if (passwordError && e.target.value !== '') setPasswordError(false)
            }}
            aria-invalid={passwordError ? true : undefined}
            aria-describedby={
              isCreate ? (passwordError ? ids.passwordError : undefined) : ids.passwordHint
            }
          />
          <button
            type="button"
            className="btn"
            onClick={() => setShowPassword((s) => !s)}
            disabled={noKey}
          >
            {showPassword ? 'Hide password' : 'Show password'}
          </button>
          <button
            type="button"
            className="btn"
            aria-expanded={generatorOpen}
            aria-controls={ids.generator}
            onClick={() => setGeneratorOpen((o) => !o)}
            disabled={noKey}
          >
            Generate password
          </button>
        </div>
        {passwordError ? (
          <p id={ids.passwordError} className="field__error">
            {FORM_MESSAGES.passwordRequired}
          </p>
        ) : null}
        {isCreate ? null : (
          <p id={ids.passwordHint} className="field__hint">
            {FORM_MESSAGES.keepPassword}
          </p>
        )}
        <div id={ids.generator} hidden={!generatorOpen}>
          {generatorOpen ? <PasswordGeneratorPanel onFill={handleFill} /> : null}
        </div>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={ids.description}>
          Description
        </label>
        <textarea
          id={ids.description}
          className="input"
          rows={4}
          value={values.description}
          onChange={(e) => update('description', e.target.value)}
        />
      </div>

      <div className="field">
        <label className="field__label" htmlFor={ids.type}>
          Resource type
        </label>
        <select
          id={ids.type}
          className="input"
          value={values.type}
          onChange={(e) => {
            if (isResourceType(e.target.value)) update('type', e.target.value)
          }}
        >
          {RESOURCE_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={ids.folder}>
          Folder
        </label>
        <select
          id={ids.folder}
          className="input"
          value={values.folderId ?? ''}
          onChange={(e) => update('folderId', e.target.value === '' ? null : e.target.value)}
          aria-describedby={folders.error ? ids.foldersError : undefined}
        >
          <option value="">No folder</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
          {currentFolderMissing ? (
            <option value={values.folderId ?? ''}>Unknown folder</option>
          ) : null}
        </select>
        {folders.isLoading ? <p className="field__hint">Loading folders…</p> : null}
        {folders.error ? (
          <>
            <p id={ids.foldersError} className="field__error">
              {FORM_MESSAGES.foldersFailed}
            </p>
            <div>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  folders.refetch().catch(() => {})
                }}
              >
                Retry loading folders
              </button>
            </div>
          </>
        ) : null}
      </div>

      <fieldset
        className="field resource-form__tags"
        aria-describedby={tags.error ? ids.tagsError : undefined}
      >
        <legend className="field__label">Tags</legend>
        {tags.isLoading ? <p className="field__hint">Loading tags…</p> : null}
        {tags.error ? (
          <>
            <p id={ids.tagsError} className="field__error">
              {FORM_MESSAGES.tagsFailed}
            </p>
            <div>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  tags.refetch().catch(() => {})
                }}
              >
                Retry loading tags
              </button>
            </div>
          </>
        ) : null}
        {tags.isSuccess && sortedTags.length === 0 ? (
          <p className="field__hint">{FORM_MESSAGES.noTags}</p>
        ) : null}
        {sortedTags.length > 0 ? (
          <ul className="resource-form__tag-list">
            {sortedTags.map((tag) => (
              <li key={tag.id}>
                {/* Explicit for/id as well as the wrapping label: jsdom matches
                    `label[for="null"]` against labels that have no `for`, so
                    axe saw every tag label as a second label of every
                    checkbox (t_a79d6edc). Browsers are unaffected either way. */}
                <label className="check resource-form__tag" htmlFor={`${uid}-tag-${tag.id}`}>
                  <input
                    id={`${uid}-tag-${tag.id}`}
                    type="checkbox"
                    checked={values.tagIds.includes(tag.id)}
                    onChange={() => toggleTag(tag.id)}
                  />
                  {tag.name}
                </label>
              </li>
            ))}
          </ul>
        ) : null}
      </fieldset>

      {formError ? (
        <p className="field__error resource-form__form-error" role="alert">
          {formError}
        </p>
      ) : null}
      {saving ? (
        <p className="field__hint" role="status">
          Saving…
        </p>
      ) : null}

      <div className="resource-form__actions">
        <button
          type="submit"
          className="btn btn--primary"
          disabled={saving || (isCreate && noKey)}
          aria-describedby={isCreate && noKey ? ids.noKey : undefined}
        >
          {isCreate ? 'Create resource' : 'Save changes'}
        </button>
        <Link to="/vault" className="btn btn--ghost resource-form__cancel">
          Cancel
        </Link>
        {!isCreate && canDeleteResource(resource.data ? { id: resourceId as string } : null) ? (
          <button
            type="button"
            className="btn btn--danger resource-form__delete"
            aria-haspopup="dialog"
            disabled={saving}
            onClick={() => setConfirmingDelete(true)}
          >
            Delete
          </button>
        ) : null}
      </div>
      {isCreate && noKey ? (
        <p id={ids.noKey} className="field__hint">
          {FORM_MESSAGES.noKey}
        </p>
      ) : null}
      {confirmingDelete ? (
        <DeleteResourceDialog
          resourceName={initialRef.current.name}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
        />
      ) : null}
    </form>
  )
}
