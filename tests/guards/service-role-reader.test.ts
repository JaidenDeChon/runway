/**
 * ADR 0004, "Sync and custody": the service-role key gets exactly one reader.
 *
 * The key holds `BYPASSRLS`. It exists in this codebase only because Plaid's
 * webhook and the daily sync run with nobody signed in, and Plaid's access
 * tokens sit in a table no session may read. Those three needs go through
 * one module, and this guard keeps it that way:
 *
 * 1. Only `server/lib/supabase-admin.ts` reads `serviceRoleKey` (or names the
 *    environment variable) in source that ships.
 * 2. Only `server/lib/plaid/repository.ts` imports `supabase-admin`.
 * 3. Nothing under `app/` mentions either, so the browser bundle cannot
 *    acquire the key even by accident, and nothing under `app/` imports from
 *    `server/lib/plaid/`.
 * 4. `supabase-admin.ts` is not in `server/utils/`, which Nitro auto-imports
 *    into every handler.
 *
 * Each rule also asserts its positive half, so the guard cannot pass by the
 * reader having been renamed out from under it.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const SHIPPED_DIRS = ['app', 'server', 'shared', 'domain', 'netlify', 'scripts']
const READER = 'server/lib/supabase-admin.ts'
const IMPORTER = 'server/lib/plaid/repository.ts'

interface SourceFile {
  readonly name: string
  readonly text: string
}

function collect(dir: string): SourceFile[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return collect(path)
    if (!/\.(ts|mts|js|mjs|vue)$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) return []
    return [{ name: relative(ROOT, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }]
  })
}

const files = SHIPPED_DIRS.flatMap((dir) => collect(join(ROOT, dir)))
const named = (name: string) => files.find((file) => file.name === name)

/** Strips comments, so a file may explain the rule without breaking it. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const READS_KEY = /serviceRoleKey|SERVICE_ROLE_KEY/
const IMPORTS_ADMIN = /from\s+['"][^'"]*supabase-admin['"]|import\(\s*['"][^'"]*supabase-admin['"]/

describe('the service-role key has one reader', () => {
  it('the reader exists and reads it', () => {
    const reader = named(READER)
    expect(reader, `${READER} is missing`).toBeDefined()
    expect(code(reader?.text ?? '')).toMatch(/serviceRoleKey/)
  })

  it('no other shipped file reads it', () => {
    const others = files
      .filter((file) => file.name !== READER && READS_KEY.test(code(file.text)))
      .map((file) => file.name)
    expect(others).toEqual([])
  })

  it('only the Plaid repository imports the reader, and it does', () => {
    const importers = files
      .filter((file) => IMPORTS_ADMIN.test(code(file.text)))
      .map((file) => file.name)
    expect(importers).toEqual([IMPORTER])
  })

  it('the reader is not auto-imported', () => {
    expect(
      files.some(
        (file) => file.name.startsWith('server/utils/') && /supabase-admin/.test(file.name),
      ),
    ).toBe(false)
  })

  it('nothing under app/ mentions the key, the reader, or the Plaid server modules', () => {
    const offenders = files
      .filter((file) => file.name.startsWith('app/'))
      .filter((file) =>
        /serviceRoleKey|SERVICE_ROLE|supabase-admin|server\/lib\/plaid|['"]plaid['"]/.test(
          file.text,
        ),
      )
      .map((file) => file.name)
    expect(offenders).toEqual([])
  })
})
