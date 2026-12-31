/**
 * The service-role Supabase client. The one reader of the service-role key.
 *
 * The key holds `BYPASSRLS`: every policy in `docs/database/rls.md` stops
 * applying to whoever holds it. ADR 0004 gives it exactly one job, because two
 * Plaid paths run with nobody signed in and so have no session to be scoped
 * by: Plaid's webhook and the daily sync. Those paths, and the custody of
 * Plaid access tokens (a table no session can read at all), go through
 * `server/lib/plaid/repository.ts`, and that module is the only one allowed to
 * import this one. `tests/guards/service-role-reader.test.ts` enforces both
 * halves: nothing else reads `serviceRoleKey`, and nothing else imports this.
 *
 * It lives in `server/lib/`, not `server/utils/`, on purpose: Nitro
 * auto-imports everything in `server/utils/` into every handler, which would
 * make this client one bare identifier away from any route.
 *
 * Every query the repository makes through it names the user it acts for
 * explicitly, because RLS is no longer there to do it.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { requireSupabaseConfig } from '#shared/supabase/config'
import type { Database } from '#shared/supabase/database.types'

export type AdminClient = SupabaseClient<Database>

export class ServiceRoleNotConfiguredError extends Error {
  constructor() {
    super('NUXT_SUPABASE_SERVICE_ROLE_KEY is empty. Bank linking needs it; see .env.example.')
    this.name = 'ServiceRoleNotConfiguredError'
  }
}

/** The slice of `useRuntimeConfig()` this needs. Passed in, so nothing here is auto-imported. */
export interface AdminRuntimeConfig {
  readonly supabase: { readonly serviceRoleKey?: string }
  readonly public: { readonly supabase: { readonly url?: string; readonly anonKey?: string } }
}

/**
 * A fresh service-role client. Not cached across requests: it holds no
 * session, so sharing one would be safe, but nothing here is hot enough to be
 * worth a module-level client that outlives the request that made it.
 */
export function createAdminClient(runtime: AdminRuntimeConfig): AdminClient {
  const { url } = requireSupabaseConfig(runtime.public.supabase)
  const key = runtime.supabase.serviceRoleKey?.trim() ?? ''
  if (!key) throw new ServiceRoleNotConfiguredError()

  return createClient<Database>(url, key, {
    // No browser, no session: never persist, never refresh, never read a URL.
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}
