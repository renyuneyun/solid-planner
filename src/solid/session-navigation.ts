import type { useSessionStore } from 'solid-helper-vue'
import { AUTH_CONFIG } from './config'

function returnStorageKey() {
  return `solid-planner:login-return:${AUTH_CONFIG.redirectUrl}`
}

export function rememberLoginReturn(url: string) {
  try {
    window.sessionStorage.setItem(returnStorageKey(), url)
  } catch {
    // Sign-in can still proceed when browser storage is unavailable.
  }
}

function forgetLoginReturn(url?: string) {
  try {
    const key = returnStorageKey()
    const saved = window.sessionStorage.getItem(key)
    if (url === undefined || saved === url) {
      window.sessionStorage.removeItem(key)
    }
    return saved
  } catch {
    return null
  }
}

export function isSolidCallback(url: URL) {
  const callback = new URL(AUTH_CONFIG.redirectUrl)
  return (
    url.origin === callback.origin &&
    url.pathname === callback.pathname &&
    url.searchParams.has('state') &&
    (url.searchParams.has('code') || url.searchParams.has('error'))
  )
}

function takeLoginReturn() {
  const saved = forgetLoginReturn()
  const callback = new URL(AUTH_CONFIG.redirectUrl)
  let destination: URL
  try {
    destination = new URL(saved ?? callback.href)
  } catch {
    return callback.href
  }
  if (
    destination.origin === callback.origin &&
    destination.pathname.startsWith(callback.pathname) &&
    !isSolidCallback(destination)
  ) {
    return destination.href
  }
  return callback.href
}

export async function initializeSolidSession(
  sessionStore: Pick<
    ReturnType<typeof useSessionStore>,
    'handleRedirectAfterLogin'
  >,
  url: URL,
) {
  if (isSolidCallback(url)) {
    const destination = takeLoginReturn()
    try {
      await sessionStore.handleRedirectAfterLogin(url.href, false)
    } finally {
      // Initialize the router after replacing the callback's history entry.
      window.history.replaceState(window.history.state, '', destination)
    }
    return
  }

  // The SDK keeps its restore URL in shared storage. Record this tab's URL while
  // it attempts silent sign-in. The SDK promise stays pending if it redirects.
  rememberLoginReturn(url.href)
  try {
    await sessionStore.handleRedirectAfterLogin(url.href, true)
  } finally {
    forgetLoginReturn(url.href)
  }
}
