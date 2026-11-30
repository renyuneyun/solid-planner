import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  initializeSolidSession,
  isSolidCallback,
  rememberLoginReturn,
} from '@/solid/session-navigation'

const config = vi.hoisted(() => ({ redirectUrl: '' }))
vi.mock('@/solid/config', () => ({ AUTH_CONFIG: config }))

const sessionStore = { handleRedirectAfterLogin: vi.fn() }

function visit(path: string) {
  window.history.replaceState(null, '', path)
  return new URL(window.location.href)
}

beforeEach(() => {
  window.sessionStorage.clear()
  sessionStore.handleRedirectAfterLogin.mockReset()
})

describe.each(['/', '/solid-planner/'])(
  'Solid session navigation at %s',
  base => {
    beforeEach(() => {
      config.redirectUrl = new URL(base, window.location.origin).href
    })

    it('returns to the exact screen after manual sign-in and consumes the destination', async () => {
      const destination = visit(base + 'all-tasks?tag=one&tag=two#task-123')
      rememberLoginReturn(destination.href)
      const callback = visit(
        base + '?code=example&state=example&iss=https%3A%2F%2Fidp.test',
      )
      sessionStore.handleRedirectAfterLogin.mockImplementationOnce(async () => {
        expect(window.location.href).toBe(callback.href)
        visit(base)
      })

      await initializeSolidSession(sessionStore, callback)

      expect(sessionStore.handleRedirectAfterLogin).toHaveBeenCalledWith(
        callback.href,
        false,
      )
      expect(window.location.href).toBe(destination.href)

      await initializeSolidSession(
        sessionStore,
        visit(base + '?code=another&state=another'),
      )
      expect(window.location.href).toBe(config.redirectUrl)
    })

    it('preserves the deep link when the SDK redirects to restore a session', async () => {
      const destination = visit(base + 'about?source=bookmark#details')
      sessionStore.handleRedirectAfterLogin.mockReturnValueOnce(
        new Promise(() => {}),
      )

      void initializeSolidSession(sessionStore, destination)
      expect(sessionStore.handleRedirectAfterLogin).toHaveBeenCalledWith(
        destination.href,
        true,
      )

      await initializeSolidSession(
        sessionStore,
        visit(base + '?code=restored&state=example'),
      )
      expect(window.location.href).toBe(destination.href)
    })

    it('returns to the originating screen when the provider denies sign-in', async () => {
      const destination = visit(base + 'all-tasks')
      rememberLoginReturn(destination.href)
      const callback = visit(base + '?error=access_denied&state=example')

      await initializeSolidSession(sessionStore, callback)

      expect(sessionStore.handleRedirectAfterLogin).toHaveBeenCalledWith(
        callback.href,
        false,
      )
      expect(window.location.href).toBe(destination.href)
    })

    it('leaves ordinary deep links in place and clears the unused destination', async () => {
      const destination = visit(base + 'about?source=bookmark#details')
      await initializeSolidSession(sessionStore, destination)
      expect(window.location.href).toBe(destination.href)

      await initializeSolidSession(
        sessionStore,
        visit(base + '?code=example&state=example'),
      )
      expect(window.location.href).toBe(config.redirectUrl)
    })

    it('does not treat query parameters on a regular route as a login callback', () => {
      expect(
        isSolidCallback(visit(base + 'about?code=example&state=example')),
      ).toBe(false)
      expect(isSolidCallback(visit(base + '?state=example'))).toBe(false)
    })

    it('falls back to the app entry page if the stored destination is on another origin', async () => {
      rememberLoginReturn('https://other.test/all-tasks')
      await initializeSolidSession(
        sessionStore,
        visit(base + '?code=example&state=example'),
      )

      expect(window.location.href).toBe(config.redirectUrl)
    })
  },
)

it('restores the destination even if handling the callback throws', async () => {
  config.redirectUrl = new URL('/', window.location.origin).href
  const destination = visit('/all-tasks#task-123')
  rememberLoginReturn(destination.href)
  sessionStore.handleRedirectAfterLogin.mockRejectedValueOnce(
    new Error('Callback failed'),
  )

  const callback = visit('/?code=example&state=example')
  await expect(initializeSolidSession(sessionStore, callback)).rejects.toThrow(
    'Callback failed',
  )

  expect(window.location.href).toBe(destination.href)
})

it('falls back to the app entry page if the stored destination is outside the deployment path', async () => {
  config.redirectUrl = new URL('/solid-planner/', window.location.origin).href
  rememberLoginReturn(
    new URL('/solid-planner-other/about', window.location.origin).href,
  )

  await initializeSolidSession(
    sessionStore,
    visit('/solid-planner/?code=example&state=example'),
  )

  expect(window.location.href).toBe(config.redirectUrl)
})
