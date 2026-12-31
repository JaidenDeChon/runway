/**
 * Reads a table past PostgREST's row cap.
 *
 * A response is silently cut at `max_rows` (`supabase/config.toml`), with
 * nothing in it to say so. For a list a person scrolls that is a nuisance; for
 * one the forecast adds up it is a wrong balance.
 */

/** Must not exceed `max_rows`, or a full page would look like the last one. */
export const PAGE_SIZE = 1000

interface PageResult<Row, ReadError> {
  readonly data: Row[] | null
  readonly error: ReadError | null
}

/**
 * Calls `readPage` with inclusive row bounds until one comes back short. The
 * query needs a total order, or rows can repeat or go missing between pages.
 */
export async function readEveryPage<Row, ReadError>(
  readPage: (from: number, to: number) => PromiseLike<PageResult<Row, ReadError>>,
): Promise<{ readonly data: Row[]; readonly error: ReadError | null }> {
  const rows: Row[] = []
  for (;;) {
    const { data, error } = await readPage(rows.length, rows.length + PAGE_SIZE - 1)
    if (error) return { data: [], error }
    rows.push(...(data ?? []))
    if ((data?.length ?? 0) < PAGE_SIZE) return { data: rows, error: null }
  }
}
