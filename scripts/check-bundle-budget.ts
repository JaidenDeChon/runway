/**
 * Fails when a page asks a phone to download more than it should (issue #21).
 *
 *     bun run build && bun run check:bundle
 *
 * What is counted is what a first visit to that page has to fetch before it
 * works: the entry chunk, its layout, the page, and everything those import,
 * gzipped, read from the manifest Nuxt itself preloads from. Total output size
 * would be simpler and would say nothing, since nobody downloads every page.
 *
 * The budgets sit just above what the largest page weighs today
 * (docs/performance.md). Raising one is allowed; doing it without noticing is
 * what this prevents. Say in the pull request what the weight buys.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const BYTES_PER_KB = 1024
const BUDGET_KB = { script: 275, style: 20 } as const

const ROOT = new URL('../', import.meta.url).pathname
const ASSETS = join(ROOT, '.output/public/_nuxt')
const MANIFEST = join(ROOT, '.output/server/chunks/virtual/precomputed.mjs')
const PAGE_PREFIX = 'pages/'
const DEFAULT_LAYOUT = 'default'

interface Resource {
  readonly file: string
}

interface Manifest {
  readonly entrypoints: readonly string[]
  readonly dependencies: Record<
    string,
    { readonly preload: Record<string, Resource>; readonly styles: Record<string, Resource> }
  >
}

interface PageWeight {
  readonly page: string
  readonly script: number
  readonly style: number
}

/**
 * The layout a page names in `definePageMeta`, which the manifest doesn't
 * record. A page whose meta can't be read fails the check instead of being
 * weighed with a layout it doesn't use.
 */
function layoutOf(page: string): string {
  const source = readFileSync(join(ROOT, 'app', page), 'utf8')
  if (!source.includes('definePageMeta(')) return DEFAULT_LAYOUT
  const layout = /definePageMeta\(\{[^}]*layout:\s*'([\w-]+)'/.exec(source)?.[1]
  if (!layout) throw new Error(`can't read which layout ${page} uses from its definePageMeta`)
  return layout
}

const gzipped = new Map<string, number>()

function gzippedKb(file: string): number {
  const known = gzipped.get(file)
  if (known !== undefined) return known
  const size = gzipSync(readFileSync(join(ASSETS, file))).byteLength / BYTES_PER_KB
  gzipped.set(file, size)
  return size
}

function weigh(manifest: Manifest, page: string): PageWeight {
  const files = new Set(
    [...manifest.entrypoints, `layouts/${layoutOf(page)}.vue`, page].flatMap((module) => {
      const dependencies = manifest.dependencies[module]
      if (!dependencies) throw new Error(`the build manifest has no entry for ${module}`)
      return [...Object.values(dependencies.preload), ...Object.values(dependencies.styles)].map(
        ({ file }) => file,
      )
    }),
  )
  const total = (extension: string): number =>
    [...files]
      .filter((file) => file.endsWith(extension))
      .reduce((sum, file) => sum + gzippedKb(file), 0)
  return { page, script: total('.js'), style: total('.css') }
}

if (!existsSync(MANIFEST)) throw new Error('no production build to measure: run `bun run build`')

const manifest: Manifest = (await import(MANIFEST)).default
const pages = Object.keys(manifest.dependencies)
  .filter((module) => module.startsWith(PAGE_PREFIX))
  .map((page) => weigh(manifest, page))
  .sort((a, b) => b.script - a.script)
// A manifest that changed shape must not read as an app that weighs nothing.
if (pages.length === 0) throw new Error('the build manifest lists no pages')

const isOver = ({ script, style }: PageWeight): boolean =>
  script > BUDGET_KB.script || style > BUDGET_KB.style

console.log(
  `Gzipped kB on a first visit (budget: ${BUDGET_KB.script} script, ${BUDGET_KB.style} style)`,
)
for (const weight of pages) {
  const figures = `${weight.script.toFixed(1).padStart(6)} ${weight.style.toFixed(1).padStart(5)}`
  console.log(`${figures}  ${weight.page}${isOver(weight) ? '  OVER BUDGET' : ''}`)
}
if (pages.some(isOver)) process.exitCode = 1
