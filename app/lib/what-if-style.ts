/**
 * How what-if marks something as previewed rather than saved.
 *
 * Apart from `what-if.ts`, which is the preview's logic and nothing else.
 */

/** A control or badge holding a previewed value. */
export const WHAT_IF_ACCENT = 'border-chart-5 text-what-if'

/** The dashed notice saying that what follows isn't saved. */
export const WHAT_IF_BANNER = `flex items-center gap-2 rounded-md border border-dashed ${WHAT_IF_ACCENT} bg-chart-5/10 px-3 py-2 text-sm font-medium`
