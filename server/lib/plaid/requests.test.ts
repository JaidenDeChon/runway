import { describe, expect, it } from 'vitest'
import { isTimeZone, parseAccountChoices, parseExchangeBody, parseLinkTokenBody } from './requests'

const ACCOUNT = '6f1c1e2a-1d3b-4c5d-8e9f-0a1b2c3d4e5f'

describe('parseLinkTokenBody', () => {
  it('reads an empty body as a new link', () => {
    for (const body of [undefined, null, '', {}]) {
      expect(parseLinkTokenBody(body)).toEqual({ ok: true, value: { itemId: null } })
    }
  })

  it('reads an itemId as update mode, and refuses one that is not an id', () => {
    expect(parseLinkTokenBody({ itemId: ACCOUNT })).toEqual({
      ok: true,
      value: { itemId: ACCOUNT },
    })
    expect(parseLinkTokenBody({ itemId: 'item-1' }).ok).toBe(false)
    expect(parseLinkTokenBody([]).ok).toBe(false)
  })

  it('ignores a user id in the body: there is nowhere for one to go', () => {
    expect(parseLinkTokenBody({ userId: ACCOUNT })).toEqual({ ok: true, value: { itemId: null } })
  })
})

describe('parseExchangeBody', () => {
  it('needs the public token and institution, and checks the time zone', () => {
    expect(
      parseExchangeBody({
        publicToken: 'public-1',
        institutionId: 'ins_1',
        timeZone: 'America/Phoenix',
      }),
    ).toEqual({
      ok: true,
      value: { publicToken: 'public-1', institutionId: 'ins_1', timeZone: 'America/Phoenix' },
    })
    expect(parseExchangeBody({ publicToken: 'public-1', institutionId: 'ins_1' })).toMatchObject({
      ok: true,
      value: { timeZone: null },
    })
    expect(parseExchangeBody({ institutionId: 'ins_1' }).ok).toBe(false)
    expect(
      parseExchangeBody({ publicToken: 'p', institutionId: 'ins_1', timeZone: 'Mars/Olympus' }).ok,
    ).toBe(false)
    expect(parseExchangeBody({ publicToken: 'x'.repeat(201), institutionId: 'ins_1' }).ok).toBe(
      false,
    )
  })
})

describe('isTimeZone', () => {
  it.each([
    ['America/Phoenix', true],
    ['UTC', true],
    ['Not/AZone', false],
    ['', false],
    [42, false],
  ])('%j → %s', (value, expected) => {
    expect(isTimeZone(value)).toBe(expected)
  })
})

describe('parseAccountChoices', () => {
  it('reads adopt, create and skip', () => {
    expect(
      parseAccountChoices({
        choices: [
          { plaidAccountId: 'a', action: 'adopt', accountId: ACCOUNT },
          { plaidAccountId: 'b', action: 'create', name: '  Card  ', color: 'chart-3' },
          { plaidAccountId: 'c', action: 'skip' },
        ],
      }),
    ).toEqual({
      ok: true,
      value: [
        { plaidAccountId: 'a', action: 'adopt', accountId: ACCOUNT },
        { plaidAccountId: 'b', action: 'create', name: 'Card', color: 'chart-3' },
        { plaidAccountId: 'c', action: 'skip' },
      ],
    })
  })

  it.each([
    [{}, 'not a list'],
    [{ choices: [] }, 'empty'],
    [{ choices: [{ plaidAccountId: 'a', action: 'delete' }] }, 'unknown action'],
    [{ choices: [{ plaidAccountId: 'a', action: 'adopt', accountId: 'x' }] }, 'bad account id'],
    [
      { choices: [{ plaidAccountId: 'a', action: 'create', name: '', color: 'chart-2' }] },
      'empty name',
    ],
    [
      {
        choices: [
          { plaidAccountId: 'a', action: 'create', name: 'x'.repeat(81), color: 'chart-2' },
        ],
      },
      'long name',
    ],
    // chart-1 is the combined line and chart-5 is what-if tinting.
    [
      { choices: [{ plaidAccountId: 'a', action: 'create', name: 'A', color: 'chart-1' }] },
      'reserved color',
    ],
    [
      {
        choices: [
          { plaidAccountId: 'a', action: 'skip' },
          { plaidAccountId: 'a', action: 'skip' },
        ],
      },
      'same bank account twice',
    ],
    [
      {
        choices: [
          { plaidAccountId: 'a', action: 'adopt', accountId: ACCOUNT },
          { plaidAccountId: 'b', action: 'adopt', accountId: ACCOUNT },
        ],
      },
      'one Runway account adopted twice',
    ],
  ] as [unknown, string][])('refuses %j (%s)', (body) => {
    expect(parseAccountChoices(body).ok).toBe(false)
  })
})
