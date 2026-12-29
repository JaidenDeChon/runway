import { describe, expect, it } from 'vitest'
import type { Statement, StatementTransaction } from '~~/domain/import/statement'
import { UnreadableStatement } from '~~/domain/import/statement'
import type { Account } from '~~/domain/types'
import {
  changesAnything,
  chosenStatement,
  countOf,
  importFailureMessage,
  MAX_FILE_MEGABYTES,
  planImport,
  readBankFile,
} from './transaction-import'

const utf8 = (text: string) => new TextEncoder().encode(text)
const CSV = 'Date,Description,Amount\n08/05/2026,Café,-4.50\n'

const descriptionIn = (bytes: Uint8Array): string | undefined => {
  const file = readBankFile(bytes)
  return file.kind === 'csv' ? file.table.rows[0]?.cells[1] : undefined
}

describe('readBankFile', () => {
  it('goes by what is in the file, not its name', () => {
    expect(readBankFile(utf8(CSV)).kind).toBe('csv')
    expect(
      readBankFile(
        utf8('<OFX><STMTRS><LEDGERBAL><BALAMT>1<DTASOF>20260805</LEDGERBAL></STMTRS></OFX>'),
      ).kind,
    ).toBe('ofx')
  })

  it('reads the encodings banks use', () => {
    expect(descriptionIn(utf8(CSV))).toBe('Café')
    const windows1252 = Uint8Array.from(CSV, (char) => char.charCodeAt(0))
    expect(descriptionIn(windows1252)).toBe('Café')
    const utf16 = new Uint8Array([
      0xff,
      0xfe,
      ...Array.from(CSV).flatMap((char) => [char.charCodeAt(0), 0]),
    ])
    expect(descriptionIn(utf16)).toBe('Café')
  })

  it.each([
    ['a PDF statement', utf8('%PDF-1.7 ...'), /PDF.*CSV, OFX or QFX/],
    ['an Excel file', utf8('PK\u0003\u0004'), /spreadsheet/],
    ['a huge file', new Uint8Array(MAX_FILE_MEGABYTES * 1024 * 1024 + 1), /larger than 10 MB/],
  ])('refuses %s with something to do about it', (_, bytes, message) => {
    expect(() => readBankFile(bytes)).toThrow(UnreadableStatement)
    expect(() => readBankFile(bytes)).toThrow(message)
  })
})

const TODAY = '2026-08-10'

const account: Account = {
  id: 'checking',
  name: 'Checking',
  balance: 100_000,
  balanceAsOf: '2026-08-05',
  color: 'chart-2',
  isDiscretionarySource: false,
}

const transaction = (sourceKey: string, date: string, amount: number): StatementTransaction => ({
  sourceKey,
  date,
  amount,
  description: sourceKey,
})

const statement: Statement = {
  transactions: [
    transaction('seen', '2026-08-02', -100),
    transaction('maybe', '2026-08-03', -200),
    transaction('new', '2026-08-04', -300),
    transaction('scheduled', '2026-08-20', -400),
  ],
  coversFrom: '2026-08-01',
  coversTo: '2026-08-20',
  balance: { amount: 90_000, asOf: '2026-08-09' },
}

const stored = [
  { date: '2026-08-02', amount: -100, sourceKey: 'seen' },
  { date: '2026-08-03', amount: -200, sourceKey: null },
]

describe('planImport and chosenStatement', () => {
  const plan = planImport(statement, { account, stored, today: TODAY })
  const keysWith = (addAnyway: string[]) =>
    chosenStatement(plan, { addAnyway: new Set(addAnyway), setBalance: true }).transactions.map(
      ({ sourceKey }) => sourceKey,
    )

  it('sorts the file into new, seen, unsure and not yet', () => {
    expect(plan.candidates.map(({ status }) => status)).toEqual([
      'already-imported',
      'possible-duplicate',
      'new',
    ])
    expect(plan.futureCount).toBe(1)
    expect(plan.statement.coversTo).toBe(TODAY)
  })

  it('adds a possible duplicate only when told to, and never one it has', () => {
    expect(keysWith([])).toEqual(['new'])
    expect(keysWith(['maybe', 'seen'])).toEqual(['maybe', 'new'])
  })

  it('offers the closing balance unless the account has a later one', () => {
    expect(plan.balance).toEqual({ amount: 90_000, asOf: '2026-08-09' })
    const later = { ...account, balanceAsOf: TODAY }
    expect(planImport(statement, { account: later, stored, today: TODAY }).balance).toBeNull()
  })

  it('leaves the balance alone when asked to', () => {
    expect(chosenStatement(plan, { addAnyway: new Set(), setBalance: false }).balance).toBeNull()
  })
})

describe('changesAnything', () => {
  const check = (over: Partial<Statement>, existing = stored) => {
    const plan = planImport(
      { ...statement, balance: null, ...over },
      {
        account,
        stored: existing,
        today: TODAY,
      },
    )
    return changesAnything(plan, chosenStatement(plan, { addAnyway: new Set(), setBalance: true }))
  }

  it('is false for a file whose every transaction is already here', () => {
    expect(check({ transactions: [transaction('seen', '2026-08-02', -100)] })).toBe(false)
  })

  it('is true for a new transaction, a newer balance or a quiet stretch', () => {
    expect(check({})).toBe(true)
    expect(
      check({
        transactions: [transaction('seen', '2026-08-02', -100)],
        balance: { amount: 1, asOf: '2026-08-09' },
      }),
    ).toBe(true)
    expect(check({ transactions: [] })).toBe(true)
  })
})

describe('importFailureMessage', () => {
  it('says the account is gone only when that is what happened', () => {
    expect(importFailureMessage(new Error('save-failed-gone'))).toMatch(/no longer there/)
    expect(importFailureMessage(new Error('save-failed'))).toMatch(/connection/)
    expect(importFailureMessage('anything else')).toMatch(/connection/)
  })
})

describe('countOf', () => {
  it('agrees with its number', () => {
    expect(countOf(1, 'transaction')).toBe('1 transaction')
    expect(countOf(1_200, 'transaction')).toBe('1,200 transactions')
    expect(countOf(0, 'transaction')).toBe('0 transactions')
  })
})
