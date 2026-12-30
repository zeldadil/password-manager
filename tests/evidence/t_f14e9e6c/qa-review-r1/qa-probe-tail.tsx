
// ── QA-PROBE (t_f14e9e6c review, not part of the PR) ──
describe('QA-PROBE stale window', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  it('QA-PROBE second add while the post-PATCH refetch is still in flight', async () => {
    const { appendFileSync } = await import('node:fs')
    const out = process.env.QA_PROBE_OUT ?? '/dev/null'
    const log = (s: string) => appendFileSync(out, `QA-PROBE ${s}\n`)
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
    const btn = () => screen.getByRole('button', { name: /^(Assign|Assigning…)$/ }) as HTMLButtonElement
    log(`refetch held 300ms after 1st PATCH: input.disabled=${input.disabled} value='${input.value}' button='${btn().textContent}' disabled=${btn().disabled}`)
    if (!input.disabled) {
      await user.type(input, 'Personal')
      await user.click(btn())
      await new Promise((r) => setTimeout(r, 200))
      log(`second add sent during the window`)
    } else {
      log(`second add impossible during the window (controls disabled)`)
    }
    release()
    await waitFor(() => expect(input.disabled).toBe(false))
    if (server.patches.length === 1) {
      await user.type(input, 'Personal')
      await user.click(btn())
      await waitFor(() => expect(server.patches.length).toBe(2))
    }
    await new Promise((r) => setTimeout(r, 300))
    log(`patches=${JSON.stringify(server.patches)}`)
    log(`server final tagIds=${JSON.stringify(server.resources[0].tagIds)}`)
  })
})
