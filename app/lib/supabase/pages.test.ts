import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PAGE_SIZE, readEveryPage } from './pages'

const table = (length: number) => Array.from({ length }, (_, index) => index)

const pagesOf =
  (rows: readonly number[], calls: [number, number][]) => (from: number, to: number) => {
    calls.push([from, to])
    return Promise.resolve({ data: rows.slice(from, to + 1), error: null })
  }

describe('readEveryPage', () => {
  it.each([
    [0, 1],
    [PAGE_SIZE - 1, 1],
    [PAGE_SIZE, 2],
    [PAGE_SIZE * 2 + 1, 3],
  ])('reads all %i rows in %i requests', async (length, requests) => {
    const calls: [number, number][] = []
    const { data, error } = await readEveryPage(pagesOf(table(length), calls))
    expect(error).toBeNull()
    expect(data).toEqual(table(length))
    expect(calls).toHaveLength(requests)
  })

  it('returns no rows at all when any page fails, never some of them', async () => {
    const failure = { code: '57014' }
    const result = await readEveryPage((from) =>
      Promise.resolve(
        from === 0 ? { data: table(PAGE_SIZE), error: null } : { data: null, error: failure },
      ),
    )
    expect(result).toEqual({ data: [], error: failure })
  })

  it('asks for no more than the API will return', () => {
    const config = readFileSync(
      fileURLToPath(new URL('../../../supabase/config.toml', import.meta.url)),
      'utf8',
    )
    const maxRows = Number(/^max_rows = (\d+)$/m.exec(config)?.[1])
    expect(PAGE_SIZE).toBeLessThanOrEqual(maxRows)
  })
})
