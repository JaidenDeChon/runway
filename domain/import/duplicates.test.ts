import { describe, expect, it } from 'vitest'
import { findDuplicates, type StoredTransaction } from './duplicates'
import type { Statement, StatementTransaction } from './statement'
import { trimToToday } from './statement'

const DAY = '2026-08-05'

const incoming = (sourceKey: string, amount = -500, date = DAY): StatementTransaction => ({
  date,
  amount,
  description: sourceKey,
  sourceKey,
})

const stored = (sourceKey: string | null, amount = -500, date = DAY): StoredTransaction => ({
  date,
  amount,
  sourceKey,
})

const statuses = (
  transactions: readonly StatementTransaction[],
  existing: readonly StoredTransaction[],
) => findDuplicates(transactions, existing).map(({ status }) => status)

describe('findDuplicates', () => {
  it('calls everything new on an empty account', () => {
    expect(statuses([incoming('a'), incoming('b')], [])).toEqual(['new', 'new'])
  })

  it('recognises a transaction it imported before', () => {
    expect(statuses([incoming('a')], [stored('a')])).toEqual(['already-imported'])
  })

  it('asks about the same day and amount under another name', () => {
    expect(statuses([incoming('csv:a')], [stored('ofx:1')])).toEqual(['possible-duplicate'])
    expect(statuses([incoming('csv:a')], [stored(null)])).toEqual(['possible-duplicate'])
  })

  it('does not ask when the day, the amount or the direction differs', () => {
    expect(
      statuses(
        [incoming('a')],
        [stored('x', -501), stored('y', 500), stored('z', -500, '2026-08-06')],
      ),
    ).toEqual(['new'])
  })

  it('lets one stored transaction explain only one incoming one', () => {
    expect(statuses([incoming('a'), incoming('b')], [stored(null)])).toEqual([
      'possible-duplicate',
      'new',
    ])
  })

  it('does not let a stored transaction match twice, by key and again by amount', () => {
    expect(statuses([incoming('a'), incoming('a#2')], [stored('a')])).toEqual([
      'already-imported',
      'new',
    ])
  })
})

describe('trimToToday', () => {
  const statement: Statement = {
    transactions: [incoming('past'), incoming('scheduled', -100, '2026-08-20')],
    coversFrom: '2026-08-01',
    coversTo: '2026-08-31',
    balance: { amount: 1, asOf: '2026-08-31' },
  }

  it('drops what has not happened yet, and says how much', () => {
    expect(trimToToday(statement, '2026-08-10')).toEqual({
      futureCount: 1,
      statement: {
        transactions: [incoming('past')],
        coversFrom: '2026-08-01',
        coversTo: '2026-08-10',
        balance: null,
      },
    })
  })

  it('leaves a finished statement alone', () => {
    expect(trimToToday(statement, '2026-09-10')).toEqual({ futureCount: 0, statement })
  })
})
