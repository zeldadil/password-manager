import { useCallback } from 'react'
import { ApiClient, ApiError } from '../api'
import { useSession } from './SessionProvider'

/** Runs one API call with the session's token; see {@link useSessionRequest}. */
export type SessionRequest = <T>(call: (client: ApiClient) => Promise<T>) => Promise<T>

function clientFor(accessToken: string | null): ApiClient {
  return new ApiClient({
    baseUrl: '/api/v1',
    // No refresh token here on purpose: ApiClient's built-in refresh posts an
    // envelope to `/api/v1/auth/refresh`, but the API serves refresh at the
    // root `/auth/refresh` with a bare body — which SessionProvider.extend()
    // owns. With `null` the client surfaces a 401 instead of refreshing itself.
    tokenStore: {
      getAccessToken: () => accessToken,
      getRefreshToken: () => null,
      setTokens: () => {},
      clear: () => {},
    },
  })
}

/**
 * Session-aware API access for the data screens (t_347b66a1).
 *
 * The returned function runs `call` with an ApiClient carrying the session's
 * access token. If the API rejects it with 401, the session is refreshed once
 * through `extend()` and the call is retried with the new token. `extend()` is
 * single-flight, so several requests rejected at the same time share one
 * refresh (t_5d6dda41). If the
 * refresh is refused, `extend()` ends the session (`expire()`: tokens cleared,
 * `/login` with replace) and the error propagates to the caller.
 *
 * Tokens stay in memory: they are read from the session context, never stored.
 */
export function useSessionRequest(): SessionRequest {
  const { accessToken, extend } = useSession()

  return useCallback<SessionRequest>(
    async (call) => {
      try {
        return await call(clientFor(accessToken))
      } catch (error) {
        if (!(error instanceof ApiError && error.isUnauthorized)) throw error
        const freshToken = await extend()
        return call(clientFor(freshToken))
      }
    },
    [accessToken, extend],
  )
}
