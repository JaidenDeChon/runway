/** Runs `regenerate_occurrences` for a set of rules the way `useRunwayData.ts` does. */

import type { MaterializationWindow } from '~~/domain/materialization'
import { desiredOccurrences } from '~~/domain/materialization'
import type { RecurringItem } from '~~/domain/types'
import type { AuthContext } from './auth'

export async function regenerate(
  context: AuthContext,
  ruleIds: readonly string[],
  window: MaterializationWindow,
  items: readonly RecurringItem[],
): Promise<{ upserted: number; deleted: number }> {
  const desired = desiredOccurrences(items, window)
  const { data, error } = await context.client.rpc('regenerate_occurrences', {
    p_rule_ids: [...ruleIds],
    p_window_start: window.start,
    p_window_end: window.end,
    p_occurrence_rule_ids: desired.map((d) => d.ruleId),
    p_occurrence_dates: desired.map((d) => d.date),
    p_occurrence_amount_cents: desired.map((d) => d.amount),
  })
  if (error) throw new Error(`regenerate_occurrences failed: ${error.message}`)
  return data?.[0] ?? { upserted: 0, deleted: 0 }
}
