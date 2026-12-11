import type { AnthropicConfig } from '../types'
import { AnthropicProvider, mapAnthropicRequest } from './anthropic-provider'
import { OpenAICompatibleProvider } from './openai-compatible-provider'
import { OpenAIResponsesProvider } from './openai-responses-provider'
import { createProvider } from './provider-factory'

const anthropicConfig: AnthropicConfig = {
  id: 'test', name: 'Test', type: 'anthropic', baseUrl: 'https://example.com',
  apiKey: 'test-only', model: 'reasoning-model', maxTokens: 4096,
}
const request = { model: 'reasoning-model', messages: [{ role: 'user' as const, content: 'Translate a short paragraph.' }] }
const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

describe('reasoning model provider compatibility', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps service thinking defaults unless explicitly disabled', () => {
    expect(mapAnthropicRequest(request)).not.toHaveProperty('thinking')
    expect(mapAnthropicRequest(request, 'auto')).not.toHaveProperty('thinking')
    expect(mapAnthropicRequest(request, 'disabled')).toHaveProperty('thinking', { type: 'disabled' })
  })

  it('preserves the saved thinking mode through factory validation and uses the configured test budget', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response({
      content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn',
    }))
    vi.stubGlobal('fetch', fetchMock)
    const provider = createProvider({ ...anthropicConfig, thinkingMode: 'disabled', maxTokens: 8192 })
    expect((await provider.testConnection()).ok).toBe(true)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body).toMatchObject({ max_tokens: 8192, thinking: { type: 'disabled' } })
    expect(body).not.toHaveProperty('temperature')
  })

  it('returns only final text when a service still produces thinking', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      content: [{ type: 'thinking', thinking: 'Private reasoning must not become a translation.' }, { type: 'text', text: '{"ok":true}' }],
      stop_reason: 'end_turn', usage: { input_tokens: 30, output_tokens: 120 },
    })))
    const result = await new AnthropicProvider(anthropicConfig).complete(request)
    expect(result.text).toBe('{"ok":true}')
    expect(result.usage?.totalTokens).toBe(150)
  })

  it.each([
    [{ type: 'thinking', thinking: 'Only reasoning before the limit.' }],
    [{ type: 'text', text: '{"segments":[' }],
  ])('reports an output limit instead of accepting missing or truncated Anthropic text', async (...content) => {
    const fetchMock = vi.fn().mockResolvedValue(response({ content, stop_reason: 'max_tokens' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(new AnthropicProvider(anthropicConfig).complete(request)).rejects.toMatchObject({ code: 'output_limit' })
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('rejects thinking-only responses even if the service does not report a token limit', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      content: [{ type: 'thinking', thinking: 'No final answer.' }], stop_reason: 'end_turn',
    })))
    await expect(new AnthropicProvider(anthropicConfig).complete(request)).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('reports OpenAI reasoning token exhaustion when content is null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      choices: [{ finish_reason: 'length', message: { content: null, reasoning_content: 'Not a final answer.' } }],
    })))
    const provider = new OpenAICompatibleProvider({ ...anthropicConfig, type: 'openai-compatible' })
    await expect(provider.complete(request)).rejects.toMatchObject({ code: 'output_limit' })
  })

  it('does not report an empty OpenAI answer as a successful request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      choices: [{ finish_reason: 'stop', message: { content: '', reasoning_content: 'No answer.' } }],
    })))
    const provider = new OpenAICompatibleProvider({ ...anthropicConfig, type: 'openai-compatible' })
    await expect(provider.complete(request)).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('uses a reasoning-capable probe budget for both OpenAI protocols', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] }))
      .mockResolvedValueOnce(response({ output: [{ content: [{ type: 'output_text', text: 'OK' }] }] }))
    vi.stubGlobal('fetch', fetchMock)
    await new OpenAICompatibleProvider({ ...anthropicConfig, type: 'openai-compatible' }).testConnection()
    await new OpenAIResponsesProvider({ ...anthropicConfig, type: 'openai-responses' }).testConnection()
    const bodies = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body))
    expect(bodies[0].max_tokens).toBe(4096)
    expect(bodies[1].max_output_tokens).toBe(4096)
    expect(bodies.every((body) => !('temperature' in body))).toBe(true)
  })

  it('rejects incomplete Responses output instead of returning a partial JSON answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({
      status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
      output: [{ content: [{ type: 'output_text', text: '{"segments":[' }] }],
    })))
    const provider = new OpenAIResponsesProvider({ ...anthropicConfig, type: 'openai-responses' })
    await expect(provider.complete(request)).rejects.toMatchObject({ code: 'output_limit' })
  })
})
