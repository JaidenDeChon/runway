import { describe, expect, it } from 'vitest'
import { parseOfx } from './ofx'
import { UnreadableStatement } from './statement'

const SGML_HEADER = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:USASCII
CHARSET:1252
COMPRESSION:NONE
OLDFILEUID:NONE
NEWFILEUID:NONE
`

interface BankFile {
  readonly transactions?: string
  readonly currency?: string
  readonly start?: string
  readonly end?: string
  readonly ledger?: string
}

/** A bank statement as OFX 1.x writes it: values are never closed. */
function sgml({
  transactions = '',
  currency = 'USD',
  start = '20260801',
  end = '20260831',
  ledger = '<LEDGERBAL><BALAMT>795.50<DTASOF>20260810120000[-7:MST]</LEDGERBAL>',
}: BankFile = {}): string {
  return `${SGML_HEADER}
<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20260810<LANGUAGE>ENG</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1
<STMTRS>
<CURDEF>${currency}
<BANKACCTFROM><BANKID>000000000<ACCTID>0000001234<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>${start}
<DTEND>${end}
${transactions}
</BANKTRANLIST>
${ledger}
<AVAILBAL><BALAMT>1.00<DTASOF>20260810</AVAILBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`
}

const COFFEE = `<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260805120000.000[-7:MST]
<TRNAMT>-4.50
<FITID>A-1
<NAME>JOE &amp; CO COFFEE
<MEMO>PHOENIX AZ
</STMTTRN>`

const PAYCHECK =
  '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260806<TRNAMT>1500.00<FITID>A-2<NAME>PAYROLL<MEMO>PAYROLL</STMTTRN>'

describe('parseOfx', () => {
  it('reads an SGML bank statement', () => {
    expect(parseOfx(sgml({ transactions: COFFEE + PAYCHECK }))).toEqual([
      {
        accountEnding: '1234',
        coversFrom: '2026-08-01',
        // DTEND says the 31st, but the file was made on the 10th.
        coversTo: '2026-08-10',
        balance: { amount: 79_550, asOf: '2026-08-10' },
        transactions: [
          {
            date: '2026-08-05',
            amount: -450,
            description: 'JOE & CO COFFEE PHOENIX AZ',
            sourceKey: 'ofx:A-1',
          },
          {
            date: '2026-08-06',
            amount: 150_000,
            description: 'PAYROLL',
            sourceKey: 'ofx:A-2',
          },
        ],
      },
    ])
  })

  it('reads an XML card statement', () => {
    const [statement] = parseOfx(`<?xml version="1.0" encoding="UTF-8"?>
      <?OFX OFXHEADER="200" VERSION="211" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>
      <OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
        <CURDEF>USD</CURDEF>
        <CCACCTFROM><ACCTID>XXXX9876</ACCTID></CCACCTFROM>
        <BANKTRANLIST><DTSTART>20260801</DTSTART><DTEND>20260805</DTEND>
          <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260803</DTPOSTED>
            <TRNAMT>-20.00</TRNAMT><FITID>Z</FITID><NAME>Books</NAME></STMTTRN>
        </BANKTRANLIST>
        <LEDGERBAL><BALAMT>-320.10</BALAMT><DTASOF>20260805</DTASOF></LEDGERBAL>
      </CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`)
    expect(statement).toMatchObject({
      accountEnding: '9876',
      coversTo: '2026-08-05',
      balance: { amount: -32_010, asOf: '2026-08-05' },
      transactions: [{ date: '2026-08-03', amount: -2_000, description: 'Books' }],
    })
  })

  it('returns every statement in a file with several accounts', () => {
    const file = sgml({ transactions: COFFEE })
    const second = file.slice(file.indexOf('<STMTRS>'), file.indexOf('</STMTRS>') + 9)
    const both = file.replace('</STMTTRNRS>', `${second.replace('1234', '5678')}</STMTTRNRS>`)
    expect(parseOfx(both).map(({ accountEnding }) => accountEnding)).toEqual(['1234', '5678'])
  })

  it('keeps two transactions a bank gave the same id', () => {
    const [statement] = parseOfx(sgml({ transactions: COFFEE + COFFEE }))
    expect(statement?.transactions.map(({ sourceKey }) => sourceKey)).toEqual([
      'ofx:A-1',
      'ofx:A-1#2',
    ])
  })

  it('still imports a quiet month, which says nothing happened', () => {
    const [statement] = parseOfx(sgml())
    expect(statement?.transactions).toEqual([])
    expect(statement?.coversTo).toBe('2026-08-10')
  })

  it.each([
    ['a file that is not OFX', 'Date,Description,Amount', /OFX statement/],
    [
      'a file with no bank statement in it',
      '<OFX><INVSTMTRS></INVSTMTRS></OFX>',
      /no bank or card/,
    ],
    ['another currency', sgml({ currency: 'CAD' }), /CAD/],
    [
      'a transaction with no readable date',
      sgml({ transactions: COFFEE + PAYCHECK.replace('20260806', 'soon') }),
      /Transaction 2 .* date/,
    ],
    [
      'a transaction with no readable amount',
      sgml({ transactions: COFFEE.replace('-4.50', 'x') }),
      /Transaction 1 .* amount/,
    ],
  ])('refuses %s whole, and says why', (_, text, message) => {
    expect(() => parseOfx(text)).toThrow(UnreadableStatement)
    expect(() => parseOfx(text)).toThrow(message)
  })
})
