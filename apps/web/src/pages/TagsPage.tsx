import { useCallback, useMemo, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSession } from '../auth/SessionProvider'
import { useSessionRequest } from '../auth/useSessionRequest'
import { tagApi, resourceTagApi, type Tag } from '../api/tags'
import { listAllPages, type ListPagesResult } from '../api/resources'
import './TagsPage.css'

const TAG_NAME_REQUIRED = 'Tag name is required'

/** The fields of a GET /api/v1/resources row this screen reads. */
interface ResourceTagRow {
  id: string
  name: string
  tagIds?: string[] | null
}

export default function TagsPage() {
  const { accessToken } = useSession()
  const queryClient = useQueryClient()
  const nameInputRef = useRef<HTMLInputElement>(null)
  const [createName, setCreateName] = useState('')
  const [createColor, setCreateColor] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [expandedResources, setExpandedResources] = useState<Set<string>>(new Set())
  const [resourceTagInput, setResourceTagInput] = useState<string>('')
  const [patchingResourceId, setPatchingResourceId] = useState<string | null>(null)

  // 401 → session refresh → retry once; a refused refresh ends at /login.
  const sessionRequest = useSessionRequest()
  const tagClient = {
    list: () => sessionRequest((c) => tagApi(c).list()),
    create: (input: { name: string; color: string | null }) =>
      sessionRequest((c) => tagApi(c).create(input)),
    delete: (id: string) => sessionRequest((c) => tagApi(c).delete(id)),
  }
  const resourceTagClient = {
    setTags: (resourceId: string, tagIds: string[]) =>
      sessionRequest((c) => resourceTagApi(c).setTags(resourceId, tagIds)),
  }

  const {
    data: tagsEnvelope,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['tags'],
    queryFn: () => tagClient.list(),
    enabled: accessToken !== null,
    refetchInterval: false,
  })

  const tags: Tag[] = useMemo(() => tagsEnvelope?.data ?? [], [tagsEnvelope])

  const createMutation = useMutation({
    mutationFn: (input: { name: string; color: string | null }) => tagClient.create(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tags'] })
      setCreateName('')
      setCreateColor('')
      setCreateError(null)
    },
    onError: (err) => {
      const message =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: string }).message)
          : 'Failed to create tag'
      setCreateError(message)
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => tagClient.delete(id),
    onMutate: (id) => setDeletingId(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tags'] })
      setDeletingId(null)
    },
    onError: () => {
      setDeletingId(null)
    },
  })

  const resourceTagsMutation = useMutation({
    mutationFn: ({ resourceId, tagIds }: { resourceId: string; tagIds: string[] }) =>
      resourceTagClient.setTags(resourceId, tagIds),
    // PATCH replaces the whole tag set, so the next add/remove must never be
    // built on a list from before this PATCH (t_f14e9e6c r2):
    //  - on 200 the server holds exactly `tagIds`, so write that into every
    //    cached resource list at once (also covers a refetch that fails);
    //  - then wait for the refetch: returning its promise from onSettled keeps
    //    the mutation pending, so Assign/Remove stay disabled until it lands.
    onSuccess: (_response, { resourceId, tagIds }) => {
      // Cached lists are ListPagesResult (listAllPages, t_fc019d5c).
      queryClient.setQueriesData<ListPagesResult<ResourceTagRow>>(
        { queryKey: ['resources'] },
        (list) =>
          list && Array.isArray(list.items)
            ? {
                ...list,
                items: list.items.map((r) =>
                  r.id === resourceId ? { ...r, tagIds: [...tagIds] } : r,
                ),
              }
            : list,
      )
    },
    onSettled: async () => {
      try {
        // On error too: a 5xx or lost reply may still have been committed.
        await queryClient.invalidateQueries({ queryKey: ['resources'] })
      } catch {
        // A failed refetch keeps the rows written above.
      }
      setPatchingResourceId(null)
      setResourceTagInput('')
    },
  })

  const handleCreate = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault()
      const trimmed = createName.trim()
      if (!trimmed) {
        setCreateError(TAG_NAME_REQUIRED)
        return
      }
      setCreateError(null)
      createMutation.mutate({ name: trimmed, color: createColor })
    },
    [createName, createColor, createMutation],
  )

  const handleDelete = useCallback(
    (id: string) => {
      if (confirm('Delete this tag? It will be removed from all resources that use it.')) {
        deleteMutation.mutate(id)
      }
    },
    [deleteMutation],
  )

  // The resource list is a subscribed query (t_f14e9e6c), not a one-off read
  // of VaultPage's cache: invalidating ['resources'] after an assignment must
  // refetch it while this screen is open. It shares VaultPage's idle key
  // (['resources', ''], same GET /resources) so either page shows the other's
  // cached rows at once and both stay in step. Same queryFn shape too: every
  // page of GET /resources (t_fc019d5c), so neither page can put a one-page
  // list into the shared cache.
  const { data: resourceList } = useQuery({
    queryKey: ['resources', ''],
    queryFn: () => sessionRequest((c) => listAllPages<ResourceTagRow>(c, '/resources')),
    enabled: accessToken !== null,
    refetchInterval: false,
  })
  const resources = useMemo(
    () => (resourceList?.items ?? []).map((r) => ({ ...r, tagIds: r.tagIds ?? [] })),
    [resourceList],
  )

  const toggleResourceExpand = useCallback((id: string) => {
    setExpandedResources((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }, [])

  const handleResourceTagAssign = useCallback(
    (resourceId: string) => {
      const raw = resourceTagInput.trim()
      if (!raw) return
      // Comma or space separated tag names — resolve to ids from current tag list.
      const names = raw
        .split(/[, ]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const nameToId = new Map(tags.map((t) => [t.name.toLowerCase(), t.id]))
      const ids = names
        .map((n) => nameToId.get(n.toLowerCase()))
        .filter((id): id is string => id !== undefined)
      if (ids.length === 0) return
      // PATCH replaces the whole tag set, so "add" sends the tags the resource
      // already has plus the new ones, without duplicates (t_f14e9e6c).
      const current = resources.find((r) => r.id === resourceId)?.tagIds ?? []
      const tagIds = [...new Set([...current, ...ids])]
      resourceTagsMutation.mutate({ resourceId, tagIds })
    },
    [resourceTagInput, tags, resources, resourceTagsMutation],
  )

  const removeResourceTag = useCallback(
    (resourceId: string, tagId: string) => {
      const current = resources.find((r) => r.id === resourceId)
      if (!current) return
      const next = current.tagIds.filter((t) => t !== tagId)
      resourceTagsMutation.mutate({ resourceId, tagIds: next })
    },
    [resources, resourceTagsMutation],
  )

  if (isLoading) {
    return (
      <div className="tags-page">
        <h1 className="tags-heading">Tags</h1>
        <div className="tags-loading" role="status" aria-live="polite">
          Loading tags…
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="tags-page">
        <h1 className="tags-heading">Tags</h1>
        <div className="tags-error" role="alert" aria-live="assertive">
          <p>Failed to load tags.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="tags-page">
      <h1 className="tags-heading">Tags</h1>

      {/* ── Create tag form ── */}
      <section className="tags-section" aria-labelledby="tags-create-heading">
        <h2 id="tags-create-heading" className="tags-section-title">
          Create tag
        </h2>
        <form onSubmit={handleCreate} className="card tags-create-form" noValidate>
          <div className="field">
            <label className="field__label" htmlFor="tag-name">
              Name
            </label>
            <input
              id="tag-name"
              ref={nameInputRef}
              type="text"
              className="input"
              placeholder="e.g. Work"
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              disabled={createMutation.isPending}
              autoComplete="off"
              aria-invalid={createError === TAG_NAME_REQUIRED ? true : undefined}
              aria-describedby={createError ? 'tag-create-error' : undefined}
            />
            {createError && (
              <p id="tag-create-error" className="field__error" role="alert">
                {createError}
              </p>
            )}
          </div>
          <div className="tags-create-row">
            <div className="field">
              <label className="field__label" htmlFor="tag-color">
                Color
              </label>
              <input
                id="tag-color"
                type="color"
                className="tags-color-input"
                value={createColor}
                onChange={(e) => setCreateColor(e.target.value)}
                disabled={createMutation.isPending}
              />
            </div>
            <div className="field tags-hex">
              <label className="field__label" htmlFor="tag-color-text">
                Hex
              </label>
              <input
                id="tag-color-text"
                type="text"
                className="input input--mono"
                value={createColor}
                onChange={(e) => setCreateColor(e.target.value)}
                disabled={createMutation.isPending}
                pattern="^#[0-9a-fA-F]{6}$"
                title="Hex color, e.g. 6-digit hex"
              />
            </div>
          </div>
          <div className="tags-create-actions">
            <button type="submit" className="btn btn--primary" disabled={createMutation.isPending}>
              {createMutation.isPending ? 'Creating…' : 'Create tag'}
            </button>
          </div>
        </form>
      </section>

      {/* ── Tag list ── */}
      <section className="tags-section" aria-labelledby="tags-list-heading">
        <h2 id="tags-list-heading" className="tags-section-title">
          Tags ({tags.length})
        </h2>
        {tags.length === 0 ? (
          <p className="tags-empty">No tags yet. Create one above.</p>
        ) : (
          <ul className="tags-grid" role="list" aria-label="Tags">
            {tags.map((tag) => (
              <li key={tag.id} className="card tags-card">
                <div className="tags-card__header">
                  <span
                    className="tags-card__color"
                    style={{ backgroundColor: tag.color ?? 'var(--border)' }}
                    aria-hidden="true"
                  />
                  <span className="tags-card__name">{tag.name}</span>
                </div>
                <div className="tags-card__meta">
                  <span className="tags-card__id">{tag.id.slice(0, 8)}…</span>
                </div>
                <div className="tags-card__actions">
                  <button
                    type="button"
                    className="btn btn--danger btn--sm"
                    onClick={() => handleDelete(tag.id)}
                    disabled={deletingId === tag.id}
                    aria-label={`Delete tag ${tag.name}`}
                  >
                    {deletingId === tag.id ? 'Deleting…' : 'Delete'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── Resource tag assignments ── */}
      <section className="tags-section" aria-labelledby="tags-assign-heading">
        <h2 id="tags-assign-heading" className="tags-section-title">
          Assign tags to resources
        </h2>
        {resources.length === 0 ? (
          <p className="tags-empty">No resources available to tag.</p>
        ) : (
          <ul className="tags-resource-list" role="list" aria-label="Resources">
            {resources.map((resource) => {
              const isExpanded = expandedResources.has(resource.id)
              return (
                <li key={resource.id} className="card tags-resource-item">
                  <button
                    type="button"
                    id={`resource-tags-${resource.id}-btn`}
                    className="tags-resource-header"
                    onClick={() => toggleResourceExpand(resource.id)}
                    aria-expanded={isExpanded}
                    aria-controls={`resource-tags-${resource.id}`}
                  >
                    <span className="tags-resource-name">{resource.name}</span>
                    <span className="tags-resource-toggle" aria-hidden="true">
                      {isExpanded ? '−' : '+'}
                    </span>
                  </button>
                  {isExpanded && (
                    <div
                      id={`resource-tags-${resource.id}`}
                      className="tags-resource-body"
                      role="region"
                      aria-labelledby={`resource-tags-${resource.id}-btn`}
                    >
                      <p className="tags-resource-current">
                        {resource.tagIds.length === 0
                          ? 'No tags assigned'
                          : resource.tagIds
                              .map((id) => {
                                const tag = tags.find((t) => t.id === id)
                                return tag ? tag.name : id.slice(0, 8) + '…'
                              })
                              .join(', ')}
                      </p>
                      <div className="field">
                        <label className="field__label" htmlFor={`assign-input-${resource.id}`}>
                          Add tags by name (comma or space separated):
                        </label>
                        <div className="field__row">
                          <input
                            id={`assign-input-${resource.id}`}
                            type="text"
                            className="input"
                            placeholder="e.g. Work, Production"
                            value={resourceTagInput}
                            onChange={(e) => setResourceTagInput(e.target.value)}
                            disabled={resourceTagsMutation.isPending || patchingResourceId !== null}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                handleResourceTagAssign(resource.id)
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn"
                            onClick={() => handleResourceTagAssign(resource.id)}
                            disabled={
                              resourceTagsMutation.isPending ||
                              patchingResourceId !== null ||
                              !resourceTagInput.trim()
                            }
                          >
                            {resourceTagsMutation.isPending ? 'Assigning…' : 'Assign'}
                          </button>
                        </div>
                      </div>
                      <ul
                        className="tags-resource-tag-list"
                        role="list"
                        aria-label={`Tags for ${resource.name}`}
                      >
                        {resource.tagIds.map((tagId) => {
                          const tag = tags.find((t) => t.id === tagId)
                          if (!tag) return null
                          return (
                            <li key={tagId} className="badge tags-resource-tag">
                              <span
                                className="tags-resource-tag__color"
                                style={{ backgroundColor: tag.color ?? 'var(--border)' }}
                                aria-hidden="true"
                              />
                              <span className="tags-resource-tag__name">{tag.name}</span>
                              <button
                                type="button"
                                className="btn btn--ghost btn--icon"
                                onClick={() => removeResourceTag(resource.id, tagId)}
                                disabled={resourceTagsMutation.isPending}
                                aria-label={`Remove ${tag.name} from ${resource.name}`}
                              >
                                ×
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
