import type { ArticleSnapshot, LLMProvider } from '../types'
import { AnthropicProvider } from '../api/anthropic-provider'
import { analyzeArticle } from './article-analyzer'

const snapshot: ArticleSnapshot = {
  region: { selector: 'article', elementId: 'article', confidence: 1, textLength: 100, paragraphCount: 1, headingCount: 0, reasons: [] },
  segments: [{ id: 'p1', tagName: 'p', elementPath: 'article > p', sourceText: 'A short article about memory.', order: 0 }],
  pageTitle: 'Memory', articleTitle: 'Memory', url: 'https://example.com/article',
}
const context = {
  topic: 'Memory', summary: 'An explanation of memory.', tone: 'Technical', audience: 'Developers',
  domain: 'Hardware', translationStyle: ['Preserve technical terms.'], terminology: [], namedEntities: [],
}
const input = { model: 'test-model', snapshot, sourceLanguage: 'auto', targetLanguage: 'zh-CN', terminology: '', requestTimeoutMs: 100 }
const mockedProvider = (complete: LLMProvider['complete']): LLMProvider => ({ complete, testConnection: vi.fn() })

describe('article analysis stage deadline', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('bounds the stage even if the provider never settles after cancellation', async () => {
    const complete = vi.fn<LLMProvider['complete']>().mockImplementation(() => new Promise(() => undefined))
    const result = analyzeArticle({ ...input, provider: mockedProvider(complete) })
    const rejection = expect(result).rejects.toMatchObject({ code: 'timeout', message: expect.stringContaining('全文分析超时') })
    await vi.advanceTimersByTimeAsync(100)
    await rejection
    expect(complete.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shares one budget between analysis and JSON repair instead of restarting the clock', async () => {
    const complete = vi.fn<LLMProvider['complete']>()
      .mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve({ text: 'invalid JSON' }), 60)))
      .mockImplementationOnce(() => new Promise(() => undefined))
    const result = analyzeArticle({ ...input, provider: mockedProvider(complete) })
    const rejection = expect(result).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(60)
    expect(complete).toHaveBeenCalledTimes(2)
    expect(complete.mock.calls[1][1]?.operation).toBe('article-analysis:json-repair')
    await vi.advanceTimersByTimeAsync(40)
    await rejection
    expect(complete.mock.calls[1][1]?.signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts long retry-after waits within the same analysis budget', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"error":{"message":"busy"}}', {
      status: 429, headers: { 'retry-after': '3600' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const provider = new AnthropicProvider({
      id: 'analysis', name: 'Test', type: 'anthropic', baseUrl: 'https://example.com', apiKey: 'test-only', model: input.model,
    })
    const result = analyzeArticle({ ...input, provider, maxRetries: 2 })
    const rejection = expect(result).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(100)
    await rejection
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves user cancellation as cancellation rather than a timeout', async () => {
    const complete = vi.fn<LLMProvider['complete']>().mockImplementation(() => new Promise(() => undefined))
    const controller = new AbortController()
    const result = analyzeArticle({ ...input, provider: mockedProvider(complete), signal: controller.signal })
    const rejection = expect(result).rejects.toMatchObject({ code: 'network', message: '请求已取消' })
    controller.abort()
    await rejection
    expect(complete.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up after a successful analysis without a repair request', async () => {
    const complete = vi.fn<LLMProvider['complete']>().mockResolvedValue({ text: JSON.stringify(context) })
    await expect(analyzeArticle({ ...input, provider: mockedProvider(complete) })).resolves.toEqual(context)
    expect(complete).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
