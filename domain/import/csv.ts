/**
 * Bank exports as CSV.
 *
 * There is no standard here, only habits: a header somewhere near the top, a
 * date, some words and an amount that is either one signed column or a pair of
 * money-out and money-in columns. `guessMapping` makes a first guess from the
 * header; the person importing confirms or corrects it, and `readCsv` applies
 * what they settled on.
 */

import type { MinorUnits } from '../money'
import type { Statement, StatementBalance, StatementTransaction } from './statement'
import { dateSpan, numberRepeats, tidyDescription, UnreadableStatement } from './statement'
import { type DateOrder, guessDateOrder, parseAmount, parseDate } from './values'

export interface CsvRow {
  /** The line the row starts on, counted from 1 as a spreadsheet does. */
  readonly line: number
  readonly cells: readonly string[]
}

export interface CsvTable {
  readonly header: readonly string[]
  readonly rows: readonly CsvRow[]
}

/** One signed column, or money out and money in as a pair. */
export type AmountColumns =
  | { readonly kind: 'single'; readonly column: number; readonly outIsPositive: boolean }
  | { readonly kind: 'split'; readonly outColumn: number; readonly inColumn: number }

export interface CsvMapping {
  readonly dateColumn: number
  readonly dateOrder: DateOrder
  readonly descriptionColumn: number
  readonly amount: AmountColumns
  /** The running balance after each row, when the file has one. */
  readonly balanceColumn: number | null
}

export interface RowProblem {
  readonly line: number
  readonly reason: string
}

const DELIMITERS = [',', ';', '\t', '|'] as const
/** A transaction row needs at least a date, a description and an amount. */
const MIN_COLUMNS = 3
/** Banks put a few lines about the account above the header, not dozens. */
const HEADER_SEARCH_ROWS = 25

const HEADER_WORDS = {
  date: /\b(date|posted|datum|fecha)\b/i,
  amount: /\b(amount|value)\b/i,
  out: /\b(debit|debits|withdrawal|withdrawals|paid out|money out|charge|charges)\b/i,
  in: /\b(credit|credits|deposit|deposits|paid in|money in|payment|payments)\b/i,
  balance: /\bbalance\b/i,
} as const

/** Best first: "Details" is the description at one bank and says only "DEBIT" at another. */
const DESCRIPTION_WORDS = [
  /\bdescription\b/i,
  /\b(payee|merchant|name)\b/i,
  /\b(memo|narrative|details|transaction)\b/i,
] as const

/** Splits text into rows, honouring quotes, embedded newlines and doubled quotes. */
function splitRows(text: string, delimiter: string): CsvRow[] {
  const rows: CsvRow[] = []
  let cells: string[] = []
  let cell = ''
  let isQuoted = false
  let line = 1
  let rowLine = 1

  const endCell = (): void => {
    cells.push(cell.trim())
    cell = ''
  }
  const endRow = (): void => {
    endCell()
    if (cells.some((value) => value !== '')) rows.push({ line: rowLine, cells })
    cells = []
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string
    if (char === '\n') line++
    if (isQuoted) {
      if (char !== '"') cell += char
      else if (text[i + 1] === '"') {
        cell += '"'
        i++
      } else isQuoted = false
    } else if (char === '"' && cell.trim() === '') {
      isQuoted = true
      cell = ''
    } else if (char === delimiter) endCell()
    else if (char === '\n') {
      endRow()
      rowLine = line
    } else cell += char
  }
  if (isQuoted)
    throw new UnreadableStatement(
      `The quote opened on line ${rowLine} is never closed, so the rest of the file can't be read.`,
    )
  endRow()
  return rows
}

/** The delimiter that splits the most rows into enough columns. */
function guessDelimiter(text: string): string {
  const scored = DELIMITERS.map((delimiter) => {
    const wide = text
      .split('\n', HEADER_SEARCH_ROWS)
      .filter((row) => row.split(delimiter).length >= MIN_COLUMNS)
    return { delimiter, wide: wide.length }
  })
  const best = scored.reduce((a, b) => (b.wide > a.wide ? b : a))
  if (best.wide === 0)
    throw new UnreadableStatement(
      "This doesn't look like a CSV of transactions. It needs at least a date, a description and an amount on each row.",
    )
  return best.delimiter
}

function isHeader(cells: readonly string[]): boolean {
  const hasMoney = cells.some(
    (cell) =>
      HEADER_WORDS.amount.test(cell) || HEADER_WORDS.out.test(cell) || HEADER_WORDS.in.test(cell),
  )
  return hasMoney && cells.some((cell) => HEADER_WORDS.date.test(cell) && !/\d/.test(cell))
}

/** Parses the file and finds its header, skipping any lines about the account above it. */
export function parseCsv(text: string): CsvTable {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (normalized.trim() === '') throw new UnreadableStatement('This file is empty.')

  const rows = splitRows(normalized, guessDelimiter(normalized))
  const headerAt = rows.slice(0, HEADER_SEARCH_ROWS).findIndex((row) => isHeader(row.cells))
  if (headerAt === -1) {
    // Some banks export no header at all. The columns are numbered instead, and
    // the person picks.
    const width = Math.max(...rows.map((row) => row.cells.length))
    const header = Array.from({ length: width }, (_, index) => `Column ${index + 1}`)
    return { header, rows: rows.filter((row) => row.cells.length >= MIN_COLUMNS) }
  }

  const header = rows[headerAt]?.cells ?? []
  const body = rows.slice(headerAt + 1)
  if (body.length === 0)
    throw new UnreadableStatement('This file has column headings but no transactions under them.')
  return { header, rows: body }
}

/** A first guess at which column is which. Wrong guesses are the person's to fix. */
export function guessMapping(table: CsvTable): CsvMapping {
  const { header, rows } = table
  const find = (word: RegExp, except: readonly number[] = []): number =>
    header.findIndex((name, index) => word.test(name) && !except.includes(index))

  const dateColumn = Math.max(find(HEADER_WORDS.date), 0)
  const balanceColumn = find(HEADER_WORDS.balance)
  const outColumn = find(HEADER_WORDS.out, [dateColumn])
  const inColumn = find(HEADER_WORDS.in, [dateColumn, outColumn])
  const amountColumn = find(HEADER_WORDS.amount, [balanceColumn])
  const isSplit = amountColumn === -1 && outColumn !== -1 && inColumn !== -1

  const taken = [dateColumn, balanceColumn, outColumn, inColumn, amountColumn]
  const described = DESCRIPTION_WORDS.map((word) => find(word, taken)).find((at) => at !== -1)
  const cellsIn = (column: number): string[] => rows.map((row) => row.cells[column] ?? '')
  const free = header.map((_, column) => column).filter((column) => !taken.includes(column))
  const isAllAmounts = (column: number): boolean =>
    cellsIn(column).every((cell) => parseAmount(cell) !== null)
  // With no heading to go by, the wordiest column is the description.
  const wordiness = (column: number): number => cellsIn(column).join('').length
  const wordiest = free
    .filter((column) => !isAllAmounts(column))
    .reduce((best, column) => (wordiness(column) > wordiness(best) ? column : best), free[0] ?? 0)

  return {
    dateColumn,
    dateOrder: guessDateOrder(cellsIn(dateColumn)).order,
    descriptionColumn: described ?? wordiest,
    amount: isSplit
      ? { kind: 'split', outColumn, inColumn }
      : {
          kind: 'single',
          column: amountColumn !== -1 ? amountColumn : (free.find(isAllAmounts) ?? 0),
          outIsPositive: false,
        },
    balanceColumn: balanceColumn === -1 ? null : balanceColumn,
  }
}

/** The signed amount on a row, or why there isn't one. */
function amountOn(cells: readonly string[], columns: AmountColumns): MinorUnits | string {
  if (columns.kind === 'single') {
    const text = cells[columns.column] ?? ''
    if (text === '') return 'has no amount'
    const amount = parseAmount(text)
    if (amount === null) return `has an amount that can't be read: "${text}"`
    return columns.outIsPositive ? -amount || 0 : amount
  }
  const out = cells[columns.outColumn] ?? ''
  const into = cells[columns.inColumn] ?? ''
  if (out === '' && into === '') return 'has no amount'
  const outAmount = out === '' ? 0 : parseAmount(out)
  const inAmount = into === '' ? 0 : parseAmount(into)
  if (outAmount === null) return `has an amount that can't be read: "${out}"`
  if (inAmount === null) return `has an amount that can't be read: "${into}"`
  // Some banks sign the money-out column and some don't; it is money out either way.
  return Math.abs(inAmount) - Math.abs(outAmount)
}

export interface CsvReading {
  /** `null` when not one row could be read. */
  readonly statement: Statement | null
  /** Rows that were left out, and why. Never dropped without saying so. */
  readonly problems: readonly RowProblem[]
}

interface ReadRow {
  readonly transaction: Omit<StatementTransaction, 'sourceKey'>
  readonly balance: MinorUnits | null
}

export function readCsv(table: CsvTable, mapping: CsvMapping): CsvReading {
  const read: ReadRow[] = []
  const problems: RowProblem[] = []

  for (const { line, cells } of table.rows) {
    const dateText = cells[mapping.dateColumn] ?? ''
    const date = parseDate(dateText, mapping.dateOrder)
    if (date === null) {
      problems.push({
        line,
        reason: dateText === '' ? 'has no date' : `has a date that can't be read: "${dateText}"`,
      })
      continue
    }
    const amount = amountOn(cells, mapping.amount)
    if (typeof amount === 'string') {
      problems.push({ line, reason: amount })
      continue
    }
    const balanceText = mapping.balanceColumn === null ? '' : (cells[mapping.balanceColumn] ?? '')
    read.push({
      transaction: {
        date,
        amount,
        description: tidyDescription(cells[mapping.descriptionColumn] ?? '') || 'No description',
      },
      balance: balanceText === '' ? null : parseAmount(balanceText),
    })
  }

  // A row that moves nothing (a fee waived, an interest rate notice) is not a
  // transaction, but its balance is still a balance.
  const moved = read.map((row) => row.transaction).filter(({ amount }) => amount !== 0)
  const span = dateSpan(moved)
  if (!span) return { statement: null, problems }

  const keys = numberRepeats(
    moved.map(
      ({ date, amount, description }) => `csv:${date}:${amount}:${description.toLowerCase()}`,
    ),
  )
  return {
    problems,
    statement: {
      transactions: moved.map((transaction, index) => ({
        ...transaction,
        sourceKey: keys[index] as string,
      })),
      coversFrom: span.from,
      coversTo: span.to,
      balance: closingBalance(read),
    },
  }
}

/**
 * The balance after the last thing that happened, from a running-balance column.
 *
 * Which end of the file that is depends on the bank, so the column has to prove
 * it: read in the right direction, each balance is the one before it plus the
 * row's own amount. If neither direction adds up throughout, the column is
 * something else (a balance per day, a pending total) and there is no answer.
 */
function closingBalance(rows: readonly ReadRow[]): StatementBalance | null {
  const addsUp = (ordered: readonly ReadRow[]): boolean =>
    ordered.every((row, index) => {
      const previous = ordered[index - 1]?.balance
      if (index === 0) return row.balance !== null
      return (
        row.balance !== null &&
        previous !== null &&
        previous !== undefined &&
        previous + row.transaction.amount === row.balance
      )
    })
  const newestFirst = [...rows].reverse()
  const ordered =
    rows.length > 1 ? [rows, newestFirst].find((candidate) => addsUp(candidate)) : undefined
  const last = ordered?.at(-1)
  return last && last.balance !== null
    ? { amount: last.balance, asOf: last.transaction.date }
    : null
}
