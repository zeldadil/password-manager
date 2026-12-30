
// ── QA-PROBE r2 (t_f14e9e6c review, not part of the PR) ──
describe('QA-PROBE r2', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  const log = async (s: string) => {
    const { appendFileSync } = await import('node:fs')
    appendFileSync(process.env.QA_PROBE_OUT ?? '/dev/null', `QA-PROBE ${s}\n`)
  }

  it('QA-PROBE P1 second add while the post-PATCH refetch is still in flight (r1 probe)', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    let patched = false
    let release: () => void = () => {}
    const held = new Promise<void>((r) => {
      release = r
    })
    const wrapped = vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'PATCH') patched = true
      if (patched && method === 'GET' && url.startsWith('/api/v1/resources')) {
        return held.then(() => server.stub(url, init))
      }
      return server.stub(url, init)
    })
    const user = await openTagsScreen(wrapped)
    await user.click(await screen.findByRole('button', { name: /github/i }))
    const input = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(input, 'Work')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(1))
    await new Promise((r) => setTimeout(r, 300))
    const btn = () =>
      screen.getByRole('button', { name: /^(Assign|Assigning…)$/ }) as HTMLButtonElement
    await log(
      `P1 refetch held 300ms after 1st PATCH: input.disabled=${input.disabled} value='${input.value}' button='${btn().textContent}' disabled=${btn().disabled}`,
    )
    if (!input.disabled) {
      await user.type(input, 'Personal')
      await user.click(btn())
      await new Promise((r) => setTimeout(r, 200))
      await log(`P1 second add sent during the window`)
    } else {
      await log(`P1 second add impossible during the window (controls disabled)`)
    }
    release()
    await waitFor(() => expect(input.disabled).toBe(false))
    if (server.patches.length === 1) {
      await user.type(input, 'Personal')
      await user.click(btn())
      await waitFor(() => expect(server.patches.length).toBe(2))
    }
    await new Promise((r) => setTimeout(r, 300))
    await log(`P1 patches=${JSON.stringify(server.patches)}`)
    await log(`P1 server final tagIds=${JSON.stringify(server.resources[0].tagIds)}`)
  })

  it('QA-PROBE P2 PATCH committed server-side but answered 500', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const wrapped = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'PATCH') {
        await server.stub(url, init)
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'x' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      }
      return server.stub(url, init)
    })
    const user = await openTagsScreen(wrapped)
    await user.click(await screen.findByRole('button', { name: /github/i }))
    const input = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(input, 'Work')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(1))
    await waitFor(() => expect(input.disabled).toBe(false))
    await new Promise((r) => setTimeout(r, 200))
    const list = screen.getByRole('list', { name: 'Tags for GitHub' })
    const gets = wrapped.mock.calls.filter(
      ([u, i]) => String(u).startsWith('/api/v1/resources') && (i?.method ?? 'GET') === 'GET',
    ).length
    await log(
      `P2 after 500: server tagIds=${JSON.stringify(server.resources[0].tagIds)} list='${list.textContent}' GET /resources count=${gets}`,
    )
    await user.type(input, 'Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(2))
    await log(`P2 second PATCH=${JSON.stringify(server.patches[1])}`)
  })
})
