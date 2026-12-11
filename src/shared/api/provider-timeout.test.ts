import type { ProviderRequestTelemetryEvent } from '../types'
import { AnthropicProvider } from './anthropic-provider'
import { OpenAICompatibleProvider } from './openai-compatible-provider'
import { OpenAIResponsesProvider } from './openai-responses-provider'
import { fetchJsonWithRetry } from './provider'

const config = { id: 'timeout', name: 'Test', baseUrl: 'https://example.com', apiKey: 'test-only', model: 'test-model' }
const request = { model: config.model, messages: [{ role: 'user' as const, content: 'hello' }] }

describe('complete response deadlines', () => {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = []
  const stalledResponse = (status = 200) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      streams.push(controller)
      controller.enqueue(new TextEncoder().encode(' '))
    },
  }), { status })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    streams.splice(0).forEach((controller) => controller.error(new Error('test cleanup')))
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(['anthropic', 'openai-compatible', 'openai-responses'] as const)(
    'times out %s while waiting for a body after HTTP 200 headers', async (type) => {
      const fetchMock = vi.fn().mockResolvedValue(stalledResponse())
      vi.stubGlobal('fetch', fetchMock)
      const provider = type === 'anthropic'
        ? new AnthropicProvider({ ...config, type })
        : type === 'openai-compatible'
          ? new OpenAICompatibleProvider({ ...config, type })
          : new OpenAIResponsesProvider({ ...config, type })
      const events: ProviderRequestTelemetryEvent[] = []
      const result = provider.complete(request, { timeoutMs: 100, maxRetries: 0, onTelemetry: (event) => events.push(event) })
      const rejection = expect(result).rejects.toMatchObject({ code: 'timeout' })
      await vi.advanceTimersByTimeAsync(100)
      await rejection
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
      expect(events.some((event) => event.type === 'response-received' && event.status === 200)).toBe(true)
      expect(events.at(-1)).toMatchObject({ type: 'request-failed', errorCode: 'timeout' })
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('cancels promptly during body reading and does not retry', async () => {
    const fetchMock = vi.fn().mockResolvedValue(stalledResponse())
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const result = new AnthropicProvider({ ...config, type: 'anthropic' }).complete(request, {
      timeoutMs: 60_000, maxRetries: 2, signal: controller.signal,
    })
    const rejection = expect(result).rejects.toMatchObject({ code: 'network', message: '请求已取消' })
    await vi.advanceTimersByTimeAsync(1)
    controller.abort()
    await rejection
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds a stalled error response body too', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stalledResponse(503)))
    const result = fetchJsonWithRetry(config.baseUrl, {}, { timeoutMs: 100, maxRetries: 0 })
    const rejection = expect(result).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(100)
    await rejection
  })

  it('retries a body timeout within the configured attempt count and aborts the old attempt', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(stalledResponse())
      .mockResolvedValueOnce(new Response('{"ok":true}'))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const events: ProviderRequestTelemetryEvent[] = []
    const result = fetchJsonWithRetry(config.baseUrl, {}, { timeoutMs: 100, maxRetries: 1, onTelemetry: (event) => events.push(event) })
    const resolved = expect(result).resolves.toEqual({ ok: true })
    await vi.advanceTimersByTimeAsync(600)
    await resolved
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true)
    expect(events.find((event) => event.type === 'retry-scheduled')).toMatchObject({ errorCode: 'timeout' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up the deadline and abort listener after a successful body read', async () => {
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"ok":true}')))
    await expect(fetchJsonWithRetry(config.baseUrl, {}, { timeoutMs: 100, signal: controller.signal })).resolves.toEqual({ ok: true })
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })
})
