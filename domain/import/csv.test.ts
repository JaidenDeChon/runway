import { describe, expect, it } from 'vitest'
import { type CsvReading, guessMapping, parseCsv, readCsv } from './csv'
import type { Statement } from './statement'
import { UnreadableStatement } from './statement'

const lines = (...rows: string[]): string => rows.join('\n')

function read(text: string): CsvReading {
  const table = parseCsv(text)
  return readCsv(table, guessMapping(table))
}

function statementIn(text: string): Statement {
  const { statement, problems } = read(text)
  expect(problems).toEqual([])
  if (!statement) throw new Error('expected a statement')
  return statement
}

const summary = (statement: Statement) =>
  statement.transactions.map(({ date, amount, description }) => [date, amount, description])

describe('parseCsv', () => {
  it('keeps delimiters, quotes and newlines that are inside quotes', () => {
    const table = parseCsv(
      'Date,Description,Amount\r\n08/05/2026,"Acme, ""The"" Store\r\nPhoenix",-4.50\r\n',
    )
    expect(table.rows).toEqual([
      { line: 2, cells: ['08/05/2026', 'Acme, "The" Store\nPhoenix', '-4.50'] },
    ])
  })

  it('counts lines the way a spreadsheet does, past blanks and embedded newlines', () => {
    const table = parseCsv(lines('Date,Description,Amount', 'a,"b', 'b",c', '', 'd,e,f'))
    expect(table.rows.map((row) => row.line)).toEqual([2, 5])
  })

  it.each([
    ['semicolons', ';'],
    ['tabs', '\t'],
    ['pipes', '|'],
  ])('splits on %s', (_, delimiter) => {
    const table = parseCsv(
      lines(['Date', 'Description', 'Amount'].join(delimiter), ['1', '2,5', '3'].join(delimiter)),
    )
    expect(table.header).toEqual(['Date', 'Description', 'Amount'])
    expect(table.rows[0]?.cells).toEqual(['1', '2,5', '3'])
  })

  it('skips a byte order mark and the lines about the account above the header', () => {
    const table = parseCsv(
      lines(
        '\uFEFFDescription,,Summary Amt.',
        'Beginning balance as of 08/01/2026,,"1,000.00"',
        '',
        'Date,Description,Amount,Running Bal.',
        '08/05/2026,Coffee,-4.50,995.50',
      ),
    )
    expect(table.header).toEqual(['Date', 'Description', 'Amount', 'Running Bal.'])
    expect(table.rows).toHaveLength(1)
  })

  it('numbers the columns when there is no header', () => {
    const table = parseCsv(lines('08/05/2026,-4.50,*,,COFFEE', '08/06/2026,-9.00,*,,LUNCH'))
    expect(table.header).toEqual(['Column 1', 'Column 2', 'Column 3', 'Column 4', 'Column 5'])
    expect(table.rows).toHaveLength(2)
  })

  it.each([
    ['an empty file', '', /empty/],
    ['a file that is not a table', 'hello there\nthis is a letter', /doesn't look like a CSV/],
    ['a header with nothing under it', 'Date,Description,Amount\n', /no transactions/],
    ['a quote that is never closed', 'Date,Description,Amount\n1,"2,3\n4,5,6', /line 2/],
  ])('refuses %s, and says why', (_, text, message) => {
    expect(() => parseCsv(text)).toThrow(UnreadableStatement)
    expect(() => parseCsv(text)).toThrow(message)
  })
})

describe('guessMapping and readCsv', () => {
  it('reads one signed amount column', () => {
    const statement = statementIn(
      lines(
        'Details,Posting Date,Description,Amount,Type,Balance',
        'DEBIT,08/06/2026,RENT,-1200.00,ACH,800.00',
        'CREDIT,08/05/2026,PAYCHECK,"1,500.00",ACH,2000.00',
      ),
    )
    expect(summary(statement)).toEqual([
      ['2026-08-06', -120_000, 'RENT'],
      ['2026-08-05', 150_000, 'PAYCHECK'],
    ])
    expect(statement.coversFrom).toBe('2026-08-05')
    expect(statement.coversTo).toBe('2026-08-06')
  })

  it('reads money out and money in from a pair of columns, whichever way they are signed', () => {
    const statement = statementIn(
      lines(
        'Date,Description,Debit,Credit',
        '2026-08-05,Coffee,4.50,',
        '2026-08-06,Lunch,-9.00,',
        '2026-08-07,Refund,,20.00',
      ),
    )
    expect(summary(statement)).toEqual([
      ['2026-08-05', -450, 'Coffee'],
      ['2026-08-06', -900, 'Lunch'],
      ['2026-08-07', 2_000, 'Refund'],
    ])
  })

  it('flips the sign for a card that lists purchases as positive', () => {
    const table = parseCsv(lines('Date,Description,Amount', '2026-08-05,Coffee,4.50'))
    const mapping = guessMapping(table)
    const { statement } = readCsv(table, {
      ...mapping,
      amount: { kind: 'single', column: 2, outIsPositive: true },
    })
    expect(statement?.transactions[0]?.amount).toBe(-450)
  })

  it('guesses columns from what is in them when there is no header', () => {
    const statement = statementIn(
      lines('08/25/2026,-4.50,*,,COFFEE SHOP', '08/26/2026,-9.00,*,,LUNCH'),
    )
    expect(summary(statement)[0]).toEqual(['2026-08-25', -450, 'COFFEE SHOP'])
  })

  it('takes the date order from the dates', () => {
    const statement = statementIn(
      lines('Date;Description;Amount', '05/08/2026;Kaffee;-4,50', '25/08/2026;Miete;-1.200,00'),
    )
    expect(summary(statement)).toEqual([
      ['2026-08-05', -450, 'Kaffee'],
      ['2026-08-25', -120_000, 'Miete'],
    ])
  })

  it('names every row it could not read and why, and keeps the rest', () => {
    const { statement, problems } = read(
      lines(
        'Date,Description,Amount',
        '08/05/2026,Coffee,-4.50',
        'Pending,Gas,-30.00',
        '08/07/2026,Lunch,TBD',
        '08/08/2026,Dinner,',
        ',Total,-34.50',
      ),
    )
    expect(statement?.transactions).toHaveLength(1)
    expect(problems).toEqual([
      { line: 3, reason: 'has a date that can\'t be read: "Pending"' },
      { line: 4, reason: 'has an amount that can\'t be read: "TBD"' },
      { line: 5, reason: 'has no amount' },
      { line: 6, reason: 'has no date' },
    ])
  })

  it('returns no statement when nothing could be read', () => {
    expect(read(lines('Date,Description,Amount', 'x,y,z')).statement).toBeNull()
  })

  it('leaves out rows that move nothing', () => {
    const statement = statementIn(
      lines('Date,Description,Amount', '08/05/2026,Fee waived,0.00', '08/06/2026,Fee,-1.00'),
    )
    expect(summary(statement)).toEqual([['2026-08-06', -100, 'Fee']])
  })

  it('fits a description to what can be stored', () => {
    const long = 'x'.repeat(300)
    const statement = statementIn(
      lines(
        'Date,Description,Amount',
        `08/05/2026,  A   B  ,-1`,
        `08/06/2026,${long},-1`,
        '08/07/2026,,-1',
      ),
    )
    expect(statement.transactions.map(({ description }) => description)).toEqual([
      'A B',
      'x'.repeat(200),
      'No description',
    ])
  })
})

describe('source keys', () => {
  const august = lines(
    'Date,Description,Amount',
    '08/05/2026,Coffee,-4.50',
    '08/05/2026,Coffee,-4.50',
    '08/06/2026,Lunch,-9.00',
  )

  it('are the same every time the file is read, and unique within it', () => {
    const keys = statementIn(august).transactions.map(({ sourceKey }) => sourceKey)
    expect(new Set(keys).size).toBe(3)
    expect(statementIn(august).transactions.map(({ sourceKey }) => sourceKey)).toEqual(keys)
  })

  it('agree between two overlapping exports, including repeats on one day', () => {
    const later = lines(
      'Date,Description,Amount',
      '08/07/2026,Gas,-30.00',
      '08/06/2026,LUNCH,-9.00',
      '08/05/2026,Coffee,-4.50',
      '08/05/2026,Coffee,-4.50',
    )
    const first = new Set(statementIn(august).transactions.map(({ sourceKey }) => sourceKey))
    const added = statementIn(later).transactions.filter(({ sourceKey }) => !first.has(sourceKey))
    expect(added.map(({ description }) => description)).toEqual(['Gas'])
  })
})

describe('the closing balance', () => {
  const header = 'Date,Description,Amount,Balance'
  const paycheck = '08/05/2026,Paycheck,1500.00,2000.00'
  const rent = '08/06/2026,Rent,-1200.00,800.00'
  const coffee = '08/06/2026,Coffee,-4.50,795.50'

  it.each([
    ['oldest first', [paycheck, rent, coffee]],
    ['newest first', [coffee, rent, paycheck]],
  ])('is found in a running balance listed %s', (_, rows) => {
    expect(statementIn(lines(header, ...rows)).balance).toEqual({
      amount: 79_550,
      asOf: '2026-08-06',
    })
  })

  it('is not guessed at when the column does not add up', () => {
    expect(
      statementIn(lines(header, paycheck, '08/06/2026,Rent,-1200.00,999.00')).balance,
    ).toBeNull()
  })

  it('is not guessed at from a single row, which proves nothing', () => {
    expect(statementIn(lines(header, paycheck)).balance).toBeNull()
  })
})
