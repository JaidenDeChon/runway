/**
 * What `resolveStack()` says when it fails — issue #68.
 *
 * Every failure used to collapse into a bare `null`, so the
 * `RUNWAY_RLS_REQUIRE_STACK=1` guards could only report the symptom ("the
 * local Supabase stack is not reachable") even when the stack was up and
 * answering and the real cause was a spawn, an exit code or a parse. That
 * sends the reader to Docker, and the shortcut out of the nuisance is to
 * switch the guard off — the one outcome `docs/testing.md` rules out.
 *
 * The other half of the job is what these reasons must **never** contain.
 * `supabase status` prints the anon key, the service-role key, the JWT secret
 * and a database connection string. A failed `execFileSync` carries that output
 * on the thrown error, and V8 quotes the offending input back inside a
 * `JSON.parse` SyntaxError. So the last test here is the load-bearing one:
 * no reason may carry a secret, whatever the CLI emitted.
 *
 * `execFileSync` is mocked. Nothing here starts a stack, needs Docker, or
 * touches a network — which is why it lives in the unit project.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const execFileSync = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFileSync }))

const {
  classifyStatusStderr,
  describeStackResolution,
  NOT_READY_BUDGET_MS,
  NOT_READY_INTERVAL_MS,
  resetStackCache,
  resolveStack,
  resolveStackFromCli,
  STATUS_TIMEOUT_MS,
  stackResolutionFailure,
} = await import('./stack')

/** Stand-ins, shaped like the real thing and worth nothing anywhere. */
const FAKE_ANON_KEY = 'fake-anon-key-aaaaaaaaaaaaaaaaaaaa'
const FAKE_SERVICE_KEY = 'fake-service-role-key-bbbbbbbbbbbb'
const FAKE_JWT_SECRET = 'fake-jwt-secret-cccccccccccccccccccc'
const FAKE_DB_URL = 'postgresql://postgres:fake-password@127.0.0.1:54322/postgres'
/**
 * Lowercase letters only, so it matches the classifier's state pattern in full
 * — the shape that only the state allow-list stands in front of.
 */
const FAKE_LOWERCASE_KEY = 'fakelowercasekeydddddddddddd'

const HEALTHY_STATUS = {
  API_URL: 'http://127.0.0.1:54321',
  DB_URL: FAKE_DB_URL,
  ANON_KEY: FAKE_ANON_KEY,
  SERVICE_ROLE_KEY: FAKE_SERVICE_KEY,
  JWT_SECRET: FAKE_JWT_SECRET,
}

/** Every secret-shaped string the CLI could have emitted, in one place. */
const SECRETS = [FAKE_ANON_KEY, FAKE_SERVICE_KEY, FAKE_JWT_SECRET, FAKE_DB_URL, FAKE_LOWERCASE_KEY]

/**
 * A *prefix* counts as a leak, which is the whole reason this is not a plain
 * `toContain` on the full value. V8 truncates the input it quotes back inside a
 * `JSON.parse` SyntaxError to about a dozen characters — `Unexpected token
 * 'k', "fake-anon-ke"... is not valid JSON` — so a message built from
 * `err.message` would disclose the front of a key while passing a whole-value
 * check. Twelve is the length V8 actually uses.
 */
const LEAK_PREFIX_LENGTH = 12

function assertNoSecret(reported: string): void {
  for (const secret of SECRETS) {
    expect(reported).not.toContain(secret)
    expect(reported).not.toContain(secret.slice(0, LEAK_PREFIX_LENGTH))
  }
}

function throwing(properties: Record<string, unknown>): () => never {
  return () => {
    throw Object.assign(new Error('mocked failure'), properties)
  }
}

beforeEach(() => {
  execFileSync.mockReset()
  resetStackCache()
  // The RUNWAY_RLS_* fast path short-circuits the subprocess entirely, and
  // these tests are about the subprocess.
  for (const key of [
    'RUNWAY_RLS_API_URL',
    'RUNWAY_RLS_DB_URL',
    'RUNWAY_RLS_ANON_KEY',
    'RUNWAY_RLS_SERVICE_ROLE_KEY',
    'RUNWAY_RLS_JWT_SECRET',
  ]) {
    delete process.env[key]
  }
})

describe('resolveStack names why it failed', () => {
  it('reports a CLI that is not on PATH as exactly that', () => {
    execFileSync.mockImplementation(throwing({ code: 'ENOENT' }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/ENOENT/)
    expect(stackResolutionFailure()).toMatch(/PATH/)
  })

  it('reports a non-zero exit with its code', () => {
    execFileSync.mockImplementation(throwing({ status: 1 }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/exited with code 1/)
  })

  it('reports output that is not JSON without quoting it', () => {
    execFileSync.mockReturnValue('Stopped services: [supabase_db_runway]')
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/not JSON/)
    // A length is a count; the text is not ours to print.
    expect(stackResolutionFailure()).not.toMatch(/Stopped services/)
  })

  it('names the fields that were missing, and only their names', () => {
    execFileSync.mockReturnValue(
      JSON.stringify({ API_URL: 'http://127.0.0.1:54321', ANON_KEY: FAKE_ANON_KEY }),
    )
    expect(resolveStack()).toBeNull()
    const reason = stackResolutionFailure() ?? ''
    expect(reason).toMatch(/DB_URL/)
    expect(reason).toMatch(/SERVICE_ROLE_KEY/)
    expect(reason).not.toMatch(/API_URL,/) // the one that was present
  })

  it('clears the reason once resolution succeeds', () => {
    execFileSync.mockImplementation(throwing({ code: 'ENOENT' }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).not.toBeNull()

    resetStackCache()
    execFileSync.mockReturnValue(JSON.stringify(HEALTHY_STATUS))
    expect(resolveStack()?.apiUrl).toBe('http://127.0.0.1:54321')
    expect(stackResolutionFailure()).toBeNull()
  })
})

describe('the loopback check is not weakened by any of this', () => {
  // Issue #68's third acceptance criterion. Naming the failure must not turn a
  // refusal into a reason: a stack pointed somewhere it must never be pointed
  // still throws, rather than becoming a `null` with an explanation attached.
  it('still throws for a non-loopback endpoint instead of reporting it as a failure', () => {
    execFileSync.mockReturnValue(
      JSON.stringify({ ...HEALTHY_STATUS, API_URL: 'https://abcdefghijkl.supabase.co' }),
    )
    expect(() => resolveStack()).toThrow()
  })

  it('leaves no swallowed reason behind after such a refusal', () => {
    execFileSync.mockReturnValue(
      JSON.stringify({ ...HEALTHY_STATUS, API_URL: 'https://abcdefghijkl.supabase.co' }),
    )
    expect(() => resolveStack()).toThrow()
    // The throw is the report. A reason here would suggest the run merely
    // failed to resolve, which is a much milder thing than what happened.
    expect(stackResolutionFailure()).toBeNull()
  })
})

describe('the sentence the guards append', () => {
  it('is empty when there is nothing to add', () => {
    execFileSync.mockReturnValue(JSON.stringify(HEALTHY_STATUS))
    resolveStack()
    expect(describeStackResolution()).toBe('')
  })

  it('points at the supported workaround when the resolver itself failed', () => {
    execFileSync.mockImplementation(throwing({ code: 'ENOENT' }))
    resolveStack()
    const sentence = describeStackResolution()
    expect(sentence).toMatch(/ENOENT/)
    // The documented path, which is still loopback-checked — not a way around
    // the guard. See docs/testing.md and issue #68.
    expect(sentence).toMatch(/RUNWAY_RLS_\*/)
  })
})

describe('no failure reason ever carries a secret', () => {
  // The whole point of the issue's fix is a message people will read and paste.
  // CLAUDE.md: never a token or a connection string, not even in an assertion.
  const cases: { name: string; arrange: () => void }[] = [
    {
      name: 'the CLI printed the key banner instead of JSON',
      arrange: () => {
        execFileSync.mockReturnValue(
          `Stopped services: [supabase_imgproxy]\nAPI URL: http://127.0.0.1:54321\n` +
            `anon key: ${FAKE_ANON_KEY}\nservice_role key: ${FAKE_SERVICE_KEY}\n` +
            `JWT secret: ${FAKE_JWT_SECRET}\nDB URL: ${FAKE_DB_URL}\n`,
        )
      },
    },
    {
      name: 'the CLI exited non-zero with the banner on the error',
      arrange: () => {
        execFileSync.mockImplementation(
          throwing({
            status: 1,
            stdout: `anon key: ${FAKE_ANON_KEY}\nservice_role key: ${FAKE_SERVICE_KEY}`,
            stderr: `JWT secret: ${FAKE_JWT_SECRET}`,
          }),
        )
      },
    },
    {
      name: 'the JSON parsed but was missing required fields',
      arrange: () => {
        execFileSync.mockReturnValue(
          JSON.stringify({ ANON_KEY: FAKE_ANON_KEY, JWT_SECRET: FAKE_JWT_SECRET }),
        )
      },
    },
    {
      // stderr is read now, to classify the failure — so it is a new way in.
      name: 'the CLI exited non-zero with key-shaped text on stderr',
      arrange: () => {
        execFileSync.mockImplementation(
          throwing({
            status: 1,
            stdout: `anon key: ${FAKE_ANON_KEY}`,
            stderr: `unexpected: ${FAKE_SERVICE_KEY} ${FAKE_JWT_SECRET} ${FAKE_DB_URL}`,
          }),
        )
      },
    },
    {
      // The one word of stderr a reason may carry is a container state. A key
      // where the state belongs must come out as `unknown`, not as the key.
      name: 'a key sits where the container state belongs',
      arrange: () => {
        execFileSync.mockImplementation(
          throwing({
            status: 1,
            stderr: `supabase_db_runway container is not ready: ${FAKE_LOWERCASE_KEY}`,
          }),
        )
      },
    },
    {
      // The case that makes the prefix check bite: the output *starts* with a
      // key, so V8's quoted snippet is the front of that key.
      name: 'the output begins with a key rather than a banner line',
      arrange: () => {
        execFileSync.mockReturnValue(FAKE_ANON_KEY)
      },
    },
  ]

  for (const { name, arrange } of cases) {
    it(`keeps every secret out of the reason when ${name}`, () => {
      arrange()
      expect(resolveStack()).toBeNull()
      const reported = `${stackResolutionFailure() ?? ''}${describeStackResolution()}`
      expect(reported).not.toBe('')
      assertNoSecret(reported)
    })
  }
})

/**
 * The CLI's own wording, from `assertContainerHealthy` in v2.122.0 (the version
 * CI pins), as it lands on stderr — with the trailer the CLI adds to every
 * error. These are the strings the classifier is matched against.
 */
const TRAILER = '\nTry rerunning the command with --debug to troubleshoot the error.\n'
const CLI_STDERR = {
  starting: `supabase_db_runway container is not ready: starting${TRAILER}`,
  unhealthy: `supabase_db_runway container is not ready: unhealthy${TRAILER}`,
  restarting: `supabase_db_runway container is not running: restarting${TRAILER}`,
  exited: `supabase_db_runway container is not running: exited${TRAILER}`,
  absent:
    'failed to inspect container health: Error response from daemon: ' +
    `No such container: supabase_db_runway${TRAILER}`,
  noDocker:
    'failed to inspect container health: Cannot connect to the Docker daemon at ' +
    `unix:///var/run/docker.sock. Is the docker daemon running?${TRAILER}`,
}

describe('classifyStatusStderr', () => {
  it('reads a database whose healthcheck has not passed yet as transient', () => {
    expect(classifyStatusStderr(CLI_STDERR.starting)).toEqual({
      kind: 'database-not-ready',
      state: 'starting',
      transient: true,
    })
  })

  it('reads an unhealthy database as settled, not transient', () => {
    expect(classifyStatusStderr(CLI_STDERR.unhealthy)).toMatchObject({
      kind: 'database-not-ready',
      transient: false,
    })
  })

  it('reads a restarting database as transient and an exited one as not', () => {
    expect(classifyStatusStderr(CLI_STDERR.restarting)).toMatchObject({
      kind: 'database-not-running',
      state: 'restarting',
      transient: true,
    })
    expect(classifyStatusStderr(CLI_STDERR.exited)).toMatchObject({
      kind: 'database-not-running',
      state: 'exited',
      transient: false,
    })
  })

  it('tells a stack that was never started apart from a Docker that is not there', () => {
    expect(classifyStatusStderr(CLI_STDERR.absent)).toEqual({ kind: 'containers-absent' })
    expect(classifyStatusStderr(CLI_STDERR.noDocker)).toEqual({ kind: 'docker-unreachable' })
  })

  it('still matches through colour codes', () => {
    expect(classifyStatusStderr(`\x1b[31m${CLI_STDERR.starting}\x1b[0m`)).toMatchObject({
      state: 'starting',
    })
  })

  it('reports a state it does not know as unknown rather than echoing it', () => {
    expect(
      classifyStatusStderr('supabase_db_runway container is not ready: frobnicating'),
    ).toMatchObject({ state: 'unknown', transient: false })
  })

  it('reports anything else as unrecognised, by length only', () => {
    expect(classifyStatusStderr('something new went wrong')).toEqual({
      kind: 'unrecognised',
      stderrLength: 24,
    })
  })
})

describe('resolveStack names what the CLI reported', () => {
  it('says a stack that was never started is down, and stops there', () => {
    execFileSync.mockImplementation(throwing({ status: 1, stderr: CLI_STDERR.absent }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/containers do not exist/)
    // Docker *is* where to look, so no hint that the stack might be up.
    expect(describeStackResolution()).toMatch(/^ Cause: /)
    expect(describeStackResolution()).not.toMatch(/RUNWAY_RLS_\*/)
  })

  it('says Docker could not be reached when it could not', () => {
    execFileSync.mockImplementation(throwing({ status: 1, stderr: CLI_STDERR.noDocker }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/Docker could not be reached/)
    expect(describeStackResolution()).not.toMatch(/RUNWAY_RLS_\*/)
  })

  it('names the state of a database that is up but unhealthy, and offers the workaround', () => {
    execFileSync.mockImplementation(throwing({ status: 1, stderr: CLI_STDERR.unhealthy }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/not ready \(health: unhealthy\)/)
    expect(describeStackResolution()).toMatch(/RUNWAY_RLS_\*/)
  })

  it('reports an error it does not recognise by length, and how to read it safely', () => {
    execFileSync.mockImplementation(throwing({ status: 2, stderr: 'brand new wording' }))
    expect(resolveStack()).toBeNull()
    const reason = stackResolutionFailure() ?? ''
    expect(reason).toMatch(/exited with code 2/)
    expect(reason).toMatch(/17 character\(s\) on stderr/)
    expect(reason).not.toMatch(/brand new wording/)
    expect(reason).toMatch(/> \/dev\/null/)
  })

  it('reports a CLI stopped by the timeout as exactly that', () => {
    execFileSync.mockImplementation(throwing({ code: 'ETIMEDOUT', signal: 'SIGTERM' }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(
      new RegExp(`did not finish within ${STATUS_TIMEOUT_MS / 1000}s`),
    )
  })

  it('reports a CLI killed by a signal', () => {
    execFileSync.mockImplementation(throwing({ status: null, signal: 'SIGKILL' }))
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/killed by SIGKILL/)
  })

  it('tells output with something in front of the JSON apart from output with none', () => {
    execFileSync.mockReturnValue(`Stopped services: [x]\n${JSON.stringify(HEALTHY_STATUS)}`)
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/first `\{` at offset 22/)

    resetStackCache()
    execFileSync.mockReturnValue('Stopped services: [x]')
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/no `\{` anywhere/)
  })

  it('reports JSON that is not an object', () => {
    execFileSync.mockReturnValue('null')
    expect(resolveStack()).toBeNull()
    expect(stackResolutionFailure()).toMatch(/not an object/)
  })
})

describe('resolveStack runs the CLI the same way from any caller', () => {
  it('pins the working directory, the timeout and the streams', () => {
    execFileSync.mockReturnValue(JSON.stringify(HEALTHY_STATUS))
    resolveStack()
    expect(execFileSync).toHaveBeenCalledTimes(1)
    const [file, args, options] = execFileSync.mock.calls[0] as [
      string,
      string[],
      { cwd: string; timeout: number; stdio: string[]; env: Record<string, string | undefined> },
    ]
    expect(file).toBe('supabase')
    expect(args).toEqual(['status', '-o', 'json'])
    // The repository root, wherever the test process was started from — the
    // CLI names the containers it inspects after the project it finds there.
    expect(existsSync(join(options.cwd, 'supabase', 'config.toml'))).toBe(true)
    expect(options.timeout).toBe(STATUS_TIMEOUT_MS)
    // stdout and stderr captured separately: stderr can be classified, and
    // still never reaches the JSON.
    expect(options.stdio).toEqual(['ignore', 'pipe', 'pipe'])
  })

  it('silences the upgrade check in the child only', () => {
    const before = process.env.SUPABASE_NO_UPDATE_NOTIFIER
    execFileSync.mockReturnValue(JSON.stringify(HEALTHY_STATUS))
    resolveStack()
    const options = execFileSync.mock.calls[0]?.[2] as { env: Record<string, string | undefined> }
    expect(options.env.SUPABASE_NO_UPDATE_NOTIFIER).toBe('1')
    expect(process.env.SUPABASE_NO_UPDATE_NOTIFIER).toBe(before)
    // The child still inherits everything else — PATH above all.
    expect(options.env.PATH).toBe(process.env.PATH)
  })
})

describe('resolveStackFromCli waits out a database that is still coming up', () => {
  /** A clock that only moves when the resolver sleeps, so the budget is exact. */
  function fakeCli(exec: () => string) {
    let now = 0
    const sleeps: number[] = []
    return {
      sleeps,
      deps: {
        exec: vi.fn(exec),
        now: () => now,
        sleep: (ms: number) => {
          sleeps.push(ms)
          now += ms
        },
      },
    }
  }

  function notReady(): never {
    throw Object.assign(new Error('mocked failure'), { status: 1, stderr: CLI_STDERR.starting })
  }

  it('resolves once the healthcheck passes', () => {
    let calls = 0
    const { deps, sleeps } = fakeCli(() => {
      calls += 1
      if (calls < 3) notReady()
      return JSON.stringify(HEALTHY_STATUS)
    })
    const resolved = resolveStackFromCli(deps)
    expect(resolved.stack?.apiUrl).toBe('http://127.0.0.1:54321')
    expect(resolved.failure).toBeNull()
    expect(sleeps).toEqual([NOT_READY_INTERVAL_MS, NOT_READY_INTERVAL_MS])
  })

  it('gives up inside the budget and says how long it waited', () => {
    const { deps, sleeps } = fakeCli(notReady)
    const resolved = resolveStackFromCli(deps)
    expect(resolved.stack).toBeNull()
    const slept = sleeps.reduce((sum, ms) => sum + ms, 0)
    expect(slept).toBeLessThanOrEqual(NOT_READY_BUDGET_MS)
    const attempts = NOT_READY_BUDGET_MS / NOT_READY_INTERVAL_MS + 1
    expect(deps.exec).toHaveBeenCalledTimes(attempts)
    expect(resolved.failure?.reason).toMatch(/not ready \(health: starting\)/)
    expect(resolved.failure?.reason).toMatch(
      new RegExp(`\\(after ${attempts} attempts over ${NOT_READY_BUDGET_MS / 1000}s\\)`),
    )
    // Still unready is not "down": the stack may be up, and the guard says so.
    expect(resolved.failure?.stackDown).toBe(false)
  })

  // The no-Docker developer's path. Waiting here would tax every `bun run
  // test` on a machine that will never have a stack.
  for (const [name, error] of [
    ['a stack that was never started', { status: 1, stderr: CLI_STDERR.absent }],
    ['no Docker', { status: 1, stderr: CLI_STDERR.noDocker }],
    ['an unhealthy database', { status: 1, stderr: CLI_STDERR.unhealthy }],
    ['a stopped database', { status: 1, stderr: CLI_STDERR.exited }],
    ['no CLI', { code: 'ENOENT' }],
    ['a timeout', { code: 'ETIMEDOUT' }],
  ] as const) {
    it(`does not wait at all for ${name}`, () => {
      const { deps, sleeps } = fakeCli(() => {
        throw Object.assign(new Error('mocked failure'), error)
      })
      expect(resolveStackFromCli(deps).stack).toBeNull()
      expect(deps.exec).toHaveBeenCalledTimes(1)
      expect(sleeps).toEqual([])
    })
  }

  it('still refuses a non-loopback stack that appears after waiting', () => {
    let calls = 0
    const { deps } = fakeCli(() => {
      calls += 1
      if (calls < 2) notReady()
      return JSON.stringify({ ...HEALTHY_STATUS, API_URL: 'https://abcdefghijkl.supabase.co' })
    })
    expect(() => resolveStackFromCli(deps)).toThrow(/hosted Supabase host/)
  })
})
