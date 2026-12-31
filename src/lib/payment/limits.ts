// src/lib/payment/limits.ts
// Amounts shared by the server and the browser. Kept free of imports so a
// client component can use it without pulling in Prisma.

/**
 * Smallest top-up a player can buy. Stripe takes about 30 cents plus 3% of
 * every payment, which is most of a 50-cent top-up and under a tenth of this.
 *
 * Checked at checkout only, never when crediting: the welcome credit and any
 * checkout opened before this was raised are smaller, and must still land.
 */
export const MINIMUM_TOP_UP_CENTS = 500

export const TOP_UP_OPTIONS_CENTS = [500, 1500, 3000]
