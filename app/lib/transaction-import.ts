/**
 * The import screen's rules: what a chosen file is, what importing it would do,
 * and what is actually sent.
 *
 * Reading the formats is `domain/import/`'s job. This is what sits between
 * those readers and the screen, kept out of the components so it can be tested
 * without one.
 */

import { compareDates, type IsoDate } from '~~/domain/dates'
import type { CsvTable } from '~~/domain/import/csv'
import { parseCsv } from '~~/domain/import/csv'
import type { ImportCandidate, StoredTransaction } from '~~/domain/import/duplicates'
import { findDuplicates } from '~~/domain/import/duplicates'
import type { OfxStatement } from '~~/domain/import/ofx'
import { parseOfx } from '~~/domain/import/ofx'
import type { Statement, StatementBalance } from '~~/domain/import/statement'
import { trimToToday, UnreadableStatement } from '~~/domain/import/statement'
import type { Account } from '~~/domain/types'

/** What the file picker offers. Extensions for desktop, types for phones, which ignore the first. */
export const BANK_FILE_TYPES =
  '.csv,.ofx,.qfx,.txt,text/csv,text/plain,application/x-ofx,application/vnd.intu.qfx'

const BYTES_PER_MEGABYTE = 1024 * 1024
/** Decades of transactions. Anything larger is the wrong file. */
export const MAX_FILE_MEGABYTES = 10

export type BankFile =
  | { readonly kind: 'csv'; readonly table: CsvTable }
  | { readonly kind: 'ofx'; readonly statements: readonly OfxStatement[] }

/** How the formats people reach for by mistake begin. */
const OTHER_FORMATS = [
  { startsWith: '%PDF', name: 'a PDF' },
  { startsWith: 'PK', name: 'a spreadsheet or a zip file' },
] as const

const UTF_16_MARK = [0xff, 0xfe] as const

/**
 * Banks write UTF-8, or the Windows encoding their export code was born with.
 * Strict UTF-8 fails on the second, which is how the two are told apart.
 */
function decode(bytes: Uint8Array): string {
  if (UTF_16_MARK.every((byte, index) => bytes[index] === byte))
    return new TextDecoder('utf-16le').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** Reads a chosen file, going by what is in it rather than what it is called. */
export function readBankFile(bytes: Uint8Array): BankFile {
  if (bytes.byteLength > MAX_FILE_MEGABYTES * BYTES_PER_MEGABYTE)
    throw new UnreadableStatement(
      `This file is larger than ${MAX_FILE_MEGABYTES} MB. Export a shorter date range and try again.`,
    )
  const text = decode(bytes)
  const other = OTHER_FORMATS.find(({ startsWith }) => text.startsWith(startsWith))
  if (other)
    throw new UnreadableStatement(
      `This is ${other.name}. Download your transactions from your bank as CSV, OFX or QFX instead.`,
    )
  return /<OFX>/i.test(text)
    ? { kind: 'ofx', statements: parseOfx(text) }
    : { kind: 'csv', table: parseCsv(text) }
}

export interface ImportPlan {
  readonly statement: Statement
  readonly candidates: readonly ImportCandidate[]
  /** Transactions the file dates after today. Left out. */
  readonly futureCount: number
  /** The file's closing balance, unless the account already has a later one. */
  readonly balance: StatementBalance | null
}

/** What importing `statement` into `account` would do. Changes nothing. */
export function planImport(
  statement: Statement,
  context: {
    readonly account: Account
    readonly stored: readonly StoredTransaction[]
    readonly today: IsoDate
  },
): ImportPlan {
  const { statement: past, futureCount } = trimToToday(statement, context.today)
  const isCurrent =
    past.balance !== null && compareDates(past.balance.asOf, context.account.balanceAsOf) >= 0
  return {
    statement: past,
    candidates: findDuplicates(past.transactions, context.stored),
    futureCount,
    balance: isCurrent ? past.balance : null,
  }
}

export interface ImportChoices {
  /** Source keys of the possible duplicates to add anyway. */
  readonly addAnyway: ReadonlySet<string>
  readonly setBalance: boolean
}

/** The statement to record once the choices are made: only what is going in. */
export function chosenStatement(plan: ImportPlan, choices: ImportChoices): Statement {
  return {
    ...plan.statement,
    transactions: plan.candidates
      .filter(
        ({ status, transaction }) =>
          status === 'new' ||
          (status === 'possible-duplicate' && choices.addAnyway.has(transaction.sourceKey)),
      )
      .map(({ transaction }) => transaction),
    balance: choices.setBalance ? plan.balance : null,
  }
}

/**
 * Whether there is any point in importing. A file with no transactions still
 * counts: it says the account was quiet on those days, which the forecast did
 * not know.
 */
export function changesAnything(plan: ImportPlan, chosen: Statement): boolean {
  return chosen.transactions.length > 0 || chosen.balance !== null || plan.candidates.length === 0
}

const IMPORT_FAILURES = {
  accountGone:
    'That account is no longer there. Nothing was imported. Reload the page and try again.',
  other: 'Nothing was imported. Check your connection and try again.',
} as const

/** What to say when `importTransactions` throws. Always that nothing was saved, because nothing was. */
export function importFailureMessage(error: unknown): string {
  return error instanceof Error && error.message === 'save-failed-gone'
    ? IMPORT_FAILURES.accountGone
    : IMPORT_FAILURES.other
}

/** `1 new transaction`, `12 new transactions`. */
export function countOf(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}
