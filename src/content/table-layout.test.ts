import tableArticle from '../test/fixtures/table-layout-article.html?raw'
import { serializeArticleToBlocks } from '../shared/export/markdown-serializer'
import { SOURCE_WRAPPER_SELECTOR } from '../shared/text-runs'
import { detectArticleRegion, findRegionElement } from './article-detector'
import { extractSemanticSegments, extractElementText } from './segment-extractor'
import { renderTranslation, restoreOriginalPage, setDisplayMode } from './translation-renderer'

describe('translation inside table layouts', () => {
  afterEach(restoreOriginalPage)

  it('translates article paragraphs once while retaining table rows, cells, and images in every display mode', () => {
    document.documentElement.innerHTML = tableArticle
    const region = detectArticleRegion()!
    const root = findRegionElement(region)!
    expect(root.matches('td.content')).toBe(true)
    const before = root.innerHTML
    const row = root.parentElement!
    const cells = [...row.children]
    const segments = extractSemanticSegments(root)
    expect(segments.map((segment) => segment.tagName)).toEqual(['h1', 'p', 'p', 'p', 'p', 'p'])
    for (const segment of segments) expect(renderTranslation(segment, '这是一段译文。', false)).toBe(true)
    expect(extractSemanticSegments(root)).toEqual(segments)
    expect([...row.children]).toEqual(cells)
    expect(root.classList.contains('ai-reader-translation-original')).toBe(false)
    expect(root.querySelectorAll('[data-ai-reader-for]')).toHaveLength(segments.length)

    for (const mode of ['bilingual', 'translation', 'original'] as const) {
      setDisplayMode(mode, 0.32, 'immersive')
      expect(window.getComputedStyle(root).display).toBe('table-cell')
      expect(window.getComputedStyle(root.querySelector('img')!.parentElement!).display).not.toBe('none')
      expect([...row.children]).toEqual(cells)
    }
    restoreOriginalPage()
    expect(root.innerHTML).toBe(before)
  })

  it('leaves translations inside data cells and preserves headers, spans, links, and export associations', () => {
    document.body.innerHTML = '<table><tbody><tr><th id="header" colspan="2"><em>Product name</em></th></tr><tr><td id="name" rowspan="2"><a href="/memory">Memory module</a></td><td id="description">High capacity</td></tr><tr><td>Fast access</td></tr></tbody></table>'
    const table = document.querySelector('table')!
    const before = table.innerHTML
    const link = table.querySelector('a')!
    const rows = [...table.rows].map((row) => [...row.cells])
    const segments = extractSemanticSegments(table)
    expect(segments).toHaveLength(4)
    for (const segment of segments) expect(renderTranslation(segment, '第一段译文。\n\n第二段译文。', false)).toBe(true)
    expect(extractSemanticSegments(table)).toEqual(segments)
    expect([...table.rows].map((row) => [...row.cells])).toEqual(rows)
    expect([...table.querySelectorAll('[data-ai-reader-for]')].every((result) => result.parentElement!.matches('td,th'))).toBe(true)
    expect(table.querySelector('a')).toBe(link)
    expect(table.querySelector('#header')?.getAttribute('colspan')).toBe('2')
    expect(table.querySelector('#name')?.getAttribute('rowspan')).toBe('2')
    setDisplayMode('translation')
    expect(window.getComputedStyle(table.querySelector('#name')!).display).toBe('table-cell')
    expect(window.getComputedStyle(table.querySelector(SOURCE_WRAPPER_SELECTOR)!).display).toBe('none')
    restoreOriginalPage()
    expect(table.innerHTML).toBe(before)

    // Simple data tables still export one translation association per cell.
    document.body.innerHTML = '<table><tr><th>Product name</th><th>Details</th></tr><tr><td>Memory module</td><td>High capacity</td></tr></table>'
    const simple = document.querySelector('table')!
    const simpleSegments = extractSemanticSegments(simple)
    const exported = serializeArticleToBlocks({ root: simple, segments: simpleSegments, baseUrl: 'https://example.com/' })
    expect(exported.blocks[0].segmentIds).toEqual(simpleSegments.map((segment) => segment.id))
  })

  it('extracts loose text around blocks within nested layout cells without translating their containers', () => {
    document.body.innerHTML = '<table><tr><td id="outer"><table><tr><td id="inner">Opening text.<h2>A section</h2><div>A div paragraph.</div><p>A standard paragraph.</p>Closing text.</td></tr></table></td></tr></table>'
    const segments = extractSemanticSegments(document.querySelector('table')!)
    expect(segments.map((segment) => segment.sourceText)).toEqual([
      'Opening text.', 'A section', 'A div paragraph.', 'A standard paragraph.', 'Closing text.',
    ])
    for (const segment of segments) expect(renderTranslation(segment, '译文', false)).toBe(true)
    expect(document.querySelectorAll('td.ai-reader-translation-original')).toHaveLength(0)
    expect(document.querySelectorAll('tr > [data-ai-reader-inserted]')).toHaveLength(0)
  })

  it('refuses stale whole-article cell segments rather than hiding the article', () => {
    document.documentElement.innerHTML = tableArticle
    const cell = document.querySelector<HTMLElement>('td.content')!
    expect(renderTranslation({
      id: 'old-cell', tagName: 'td', sourceText: extractElementText(cell),
      elementPath: 'td.content', order: 0,
    }, '旧的整格译文', false)).toBe(false)
    expect(cell.matches('.ai-reader-translation-original')).toBe(false)
    expect(cell.parentElement!.children).toHaveLength(1)
  })
})
