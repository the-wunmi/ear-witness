import { z } from 'zod';

/** Nominal mains frequency of a power grid. */
export const GridHz = z.union([z.literal(50), z.literal(60)]);
export type GridHz = z.infer<typeof GridHz>;

/** Grid choice supplied by a user or caller: detect automatically or force one. */
export const GridRequest = z.enum(['auto', '50', '60']);
export type GridRequest = z.infer<typeof GridRequest>;

export const Probability = z.number().min(0).max(1);

export const IsoDateTime = z.iso.datetime({ offset: true });

/** Calendar day in UTC, YYYY-MM-DD. */
export const IsoDate = z.iso.date();

export const Sha256Hex = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * A closed UTC interval. Used for time hints ("I was told this was recorded between ...")
 * and for describing searched reference coverage.
 */
export const TimeRange = z
  .object({
    from: IsoDateTime,
    to: IsoDateTime,
  })
  .refine((r) => Date.parse(r.from) < Date.parse(r.to), {
    message: '"from" must be earlier than "to"',
    path: ['to'],
  });
export type TimeRange = z.infer<typeof TimeRange>;
