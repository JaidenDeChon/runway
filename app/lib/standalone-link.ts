/**
 * A link that stands on its own line rather than inside a sentence, such as
 * "Skip to dashboard".
 *
 * 44px tall on a phone, the touch minimum `field.ts` explains, and no taller
 * than its words on a desktop. A link inside a sentence is exempt and should
 * not use this: growing it would push the lines around it apart.
 */
export const STANDALONE_LINK = 'inline-flex min-h-11 items-center lg:min-h-0'
