/**
 * OFX and QFX statements.
 *
 * Two syntaxes share the name: 1.x is SGML, where a value's tag is never
 * closed, and 2.x is XML. Both close every aggregate, and neither nests a value
 * inside a value, so one tag walk reads both.
 */

import type { IsoDate } from '../dates'
import { maxDate, minDate } from '../dates'
import type { MinorUnits } from '../money'
import type { Statement, StatementBalance, StatementTransaction } from './statement'
import { dateSpan, numberRepeats, tidyDescription, UnreadableStatement } from './statement'
import { parseAmount, parseDate } from './values'

export interface OfxStatement extends Statement {
  /** The end of the account number, enough to tell two accounts in one file apart. */
  readonly accountEnding: string
}

const SUPPORTED_CURRENCY = 'USD'
const ACCOUNT_ENDING_LENGTH = 4

const STATEMENT_TAGS = new Set(['STMTRS', 'CCSTMTRS'])
const ACCOUNT_TAGS = new Set(['BANKACCTFROM', 'CCACCTFROM'])

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

type Fields = Map<string, string>

interface RawStatement {
  readonly fields: Fields
  readonly account: Fields
  readonly ledger: Fields
  readonly transactions: Fields[]
}

function decodeEntities(text: string): string {
  return text.replace(/&(#\d+|[a-z]+);/gi, (whole, name: string) =>
    name.startsWith('#')
      ? String.fromCodePoint(Number(name.slice(1)))
      : (ENTITIES[name.toLowerCase()] ?? whole),
  )
}

/** Walks the tags, filing each value under the aggregate it belongs to. */
function readStatements(text: string): RawStatement[] {
  const statements: RawStatement[] = []
  let current: RawStatement | null = null
  let target: Fields | null = null

  for (const [, slash, rawName = '', rawValue = ''] of text.matchAll(
    /<(\/?)([A-Za-z0-9._]+)>([^<]*)/g,
  )) {
    const name = rawName.toUpperCase()
    const value = decodeEntities(rawValue).trim()

    if (STATEMENT_TAGS.has(name)) {
      if (slash) current = null
      else {
        current = { fields: new Map(), account: new Map(), ledger: new Map(), transactions: [] }
        statements.push(current)
      }
      target = current?.fields ?? null
    } else if (!current) {
    } else if (slash) {
      if (name === 'STMTTRN' || name === 'LEDGERBAL' || ACCOUNT_TAGS.has(name))
        target = current.fields
    } else if (name === 'STMTTRN') {
      target = new Map()
      current.transactions.push(target)
    } else if (name === 'LEDGERBAL') target = current.ledger
    else if (ACCOUNT_TAGS.has(name)) target = current.account
    // An available balance has the same two tags as the ledger one. Sending
    // its values nowhere is what keeps the two apart.
    else if (name === 'AVAILBAL') target = new Map()
    else if (value !== '' && target && !target.has(name)) target.set(name, value)
  }
  return statements
}

/** `20261229120000[-5:EST]` as the calendar day the bank wrote. */
function readDate(text: string | undefined): IsoDate | null {
  return text === undefined ? null : parseDate(text, 'month-first')
}

function readTransaction(
  fields: Fields,
  position: number,
): Omit<StatementTransaction, 'sourceKey'> & { readonly bankId: string | undefined } {
  const date = readDate(fields.get('DTPOSTED'))
  if (date === null)
    throw new UnreadableStatement(`Transaction ${position} in this file has no readable date.`)
  const amount = parseAmount(fields.get('TRNAMT') ?? '')
  if (amount === null)
    throw new UnreadableStatement(`Transaction ${position} in this file has no readable amount.`)

  // Banks cut NAME at 32 characters and often carry on in MEMO.
  const name = fields.get('NAME') ?? ''
  const memo = fields.get('MEMO') ?? ''
  const words = name.includes(memo) ? name : `${name} ${memo}`
  return {
    date,
    amount,
    description: tidyDescription(words) || (fields.get('TRNTYPE') ?? 'No description'),
    bankId: fields.get('FITID'),
  }
}

function readBalance(ledger: Fields): StatementBalance | null {
  const amount: MinorUnits | null = parseAmount(ledger.get('BALAMT') ?? '')
  const asOf = readDate(ledger.get('DTASOF'))
  return amount === null || asOf === null ? null : { amount, asOf }
}

function toStatement(raw: RawStatement): OfxStatement {
  const currency = raw.fields.get('CURDEF') ?? SUPPORTED_CURRENCY
  if (currency.toUpperCase() !== SUPPORTED_CURRENCY)
    throw new UnreadableStatement(
      `This statement is in ${currency}. Runway only keeps US dollar accounts.`,
    )

  const read = raw.transactions
    .map((fields, index) => readTransaction(fields, index + 1))
    .filter(({ amount }) => amount !== 0)
  const keys = numberRepeats(
    read.map(({ bankId, date, amount, description }) =>
      bankId ? `ofx:${bankId}` : `ofx:${date}:${amount}:${description.toLowerCase()}`,
    ),
  )
  const balance = readBalance(raw.ledger)
  const span = dateSpan(read)
  const start = readDate(raw.fields.get('DTSTART')) ?? span?.from ?? balance?.asOf
  // The bank may say the list runs to a day it hasn't reached yet, so it is
  // complete only as far as the balance it was taken with, or its last entry.
  const listedTo = readDate(raw.fields.get('DTEND')) ?? span?.to ?? balance?.asOf
  if (!start || !listedTo)
    throw new UnreadableStatement('This statement has no transactions and no balance in it.')
  const knownTo = balance ? minDate(listedTo, balance.asOf) : listedTo

  return {
    accountEnding: (raw.account.get('ACCTID') ?? '').slice(-ACCOUNT_ENDING_LENGTH),
    transactions: read.map(({ date, amount, description }, index) => ({
      date,
      amount,
      description,
      sourceKey: keys[index] as string,
    })),
    coversFrom: span ? minDate(start, span.from) : start,
    coversTo: maxDate(span ? maxDate(knownTo, span.to) : knownTo, start),
    balance,
  }
}

/** Every bank or card statement in the file. Throws `UnreadableStatement` rather than return a partial one. */
export function parseOfx(text: string): OfxStatement[] {
  if (!/<OFX>/i.test(text))
    throw new UnreadableStatement("This file doesn't contain an OFX statement.")
  const statements = readStatements(text)
  if (statements.length === 0)
    throw new UnreadableStatement(
      'This file has no bank or card statement in it. Investment and loan statements can’t be imported.',
    )
  return statements.map(toStatement)
}
