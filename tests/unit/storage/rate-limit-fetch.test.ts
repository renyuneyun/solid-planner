import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  withRateLimitRetry,
  FetchRetryExhaustedError,
} from '@/storage/soukai/rate-limit-fetch'

const response = (status: number, headers: Record<string, string> = {}) =>
  ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  }) as unknown as Response

describe('withRateLimitRetry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns a successful response without retrying', async () => {
    const fetchFn = vi.fn().mockResolvedValue(response(200))
    const fetch = withRateLimitRetry(fetchFn)

    const result = await fetch('https://pod/tasks/')

    expect(result.status).toBe(200)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('aborts a request that stalls beyond the deadline', async () => {
    const fetchFn = vi.fn(
      (_input, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal!.reason),
          )
        }),
    )
    const fetch = withRateLimitRetry(fetchFn, { timeoutMs: 10 })
    await expect(fetch('https://pod/tasks/')).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    expect(fetchFn.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
  })

  it('surfaces a forbidden read before Soukai can treat it as missing', async () => {
    const fetchFn = vi.fn().mockResolvedValue(response(403))
    const fetch = withRateLimitRetry(fetchFn)

    await expect(fetch('https://pod/tasks/private')).rejects.toThrow('HTTP 403')
  })

  it('rejects an incomplete task-container read even when the HTTP status is 2xx', async () => {
    const fetch = withRateLimitRetry(vi.fn().mockResolvedValue(response(206)))

    await expect(fetch('https://pod/tasks/')).rejects.toThrow('HTTP 206')
  })

  it('does not replay a non-idempotent write after an ambiguous gateway failure', async () => {
    vi.useFakeTimers()
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(response(504))
      .mockResolvedValue(response(201))
    const fetch = withRateLimitRetry(fetchFn)

    const result = fetch('https://pod/tasks/', { method: 'POST' })
    const failed = expect(result).rejects.toThrow('HTTP 504')
    await vi.runAllTimersAsync()
    await failed
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('passes non-retryable statuses (e.g. 404) through unchanged', async () => {
    const fetchFn = vi.fn().mockResolvedValue(response(404))
    const fetch = withRateLimitRetry(fetchFn)

    const result = await fetch('https://pod/tasks/')

    expect(result.status).toBe(404)
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('retries a 429 until it succeeds, honoring Retry-After in seconds', async () => {
    vi.useFakeTimers()
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(response(429, { 'retry-after': '2' }))
      .mockResolvedValueOnce(response(200))
    const fetch = withRateLimitRetry(fetchFn, { baseDelayMs: 1000 })

    const promise = fetch('https://pod/tasks/')
    await vi.advanceTimersByTimeAsync(2000)
    const result = await promise

    expect(result.status).toBe(200)
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })

  it('uses exponential backoff when no Retry-After header is present', async () => {
    vi.useFakeTimers()
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(response(429))
      .mockResolvedValueOnce(response(429))
      .mockResolvedValueOnce(response(200))
    const fetch = withRateLimitRetry(fetchFn, { baseDelayMs: 1000 })

    // Delays: 1000ms, 2000ms
    const promise = fetch('https://pod/tasks/')
    await vi.advanceTimersByTimeAsync(1000)
    expect(fetchFn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2000)
    const result = await promise

    expect(result.status).toBe(200)
    expect(fetchFn).toHaveBeenCalledTimes(3)
  })

  it('throws FetchRetryExhaustedError when the 429 persists', async () => {
    vi.useFakeTimers()
    const fetchFn = vi.fn().mockResolvedValue(response(429))
    const fetch = withRateLimitRetry(fetchFn, {
      maxRetries: 2,
      baseDelayMs: 1000,
    })

    const promise = fetch('https://pod/tasks/deadbeef')
    const expectation = expect(promise).rejects.toBeInstanceOf(
      FetchRetryExhaustedError,
    )
    await vi.runAllTimersAsync()
    await expectation
    expect(fetchFn).toHaveBeenCalledTimes(3) // initial + 2 retries
  })
})
