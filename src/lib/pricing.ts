import { MONEY_MAX } from './format';

export type CommissionMode = 'PKR' | 'PERCENT';

export interface CarPricingInput {
  hasInvestor: boolean;
  useSplit: boolean;
  commissionMode: CommissionMode;
  investorRateDay: number;
  investorRate12h: number;
  commissionDay: number;
  commission12h: number;
  commissionPercent: number;
  directRateDay: number;
  directRate12h: number;
}

export interface CarPricingResult {
  rateDay: number;
  rate12h: number;
  investorRateDay: number | null;
  investorRate12h: number | null;
  commissionMode: CommissionMode;
  commissionDay: number;
  commission12h: number;
  commissionPercent: number | null;
}

export interface VehiclePricingLike {
  investorId?: number | null;
  rateDay: number;
  rate12h: number;
  investorRateDay?: number | null;
  investorRate12h?: number | null;
  commissionMode?: string | null;
  commissionDay?: number | null;
  commission12h?: number | null;
  commissionPercent?: string | number | null;
}

const HOUR_MS = 3_600_000;

function clampMoney(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(MONEY_MAX, Math.max(0, Math.round(n)));
}

/** Percentage bounded to [0, 999.99] with 2 decimal places (matches numeric(5, 2)). */
export function clampCommissionPercent(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(999.99, Math.max(0, Math.round(n * 100) / 100));
}

/** True when a vehicle has explicit investor + commission split rates configured. */
export function hasCarSplit(v: Pick<VehiclePricingLike, 'investorId' | 'investorRateDay' | 'investorRate12h'>): boolean {
  return Boolean(
    v.investorId &&
    v.investorRateDay !== null &&
    v.investorRateDay !== undefined &&
    v.investorRate12h !== null &&
    v.investorRate12h !== undefined,
  );
}

/** Effective markup percentage of commission over investor rate, or null when investor rate is 0. */
export function effectiveCommissionPercent(investorRate: number, commission: number): number | null {
  if (!(investorRate > 0)) return null;
  return Math.round(((commission / investorRate) * 100) * 10) / 10;
}

/**
 * Compute final customer rates (`rateDay`, `rate12h`) and stored split fields from form inputs.
 * When `hasInvestor && useSplit`, customer price = investor payout + office commission.
 */
export function computeCarPricing(input: CarPricingInput): CarPricingResult {
  if (!input.hasInvestor || !input.useSplit) {
    return {
      rateDay: clampMoney(input.directRateDay),
      rate12h: clampMoney(input.directRate12h),
      investorRateDay: null,
      investorRate12h: null,
      commissionMode: 'PKR',
      commissionDay: 0,
      commission12h: 0,
      commissionPercent: null,
    };
  }

  const investorRateDay = clampMoney(input.investorRateDay);
  const investorRate12h = clampMoney(input.investorRate12h);

  if (input.commissionMode === 'PERCENT') {
    const pct = clampCommissionPercent(input.commissionPercent);
    const commissionDay = clampMoney((investorRateDay * pct) / 100);
    const commission12h = clampMoney((investorRate12h * pct) / 100);
    return {
      rateDay: clampMoney(investorRateDay + commissionDay),
      rate12h: clampMoney(investorRate12h + commission12h),
      investorRateDay,
      investorRate12h,
      commissionMode: 'PERCENT',
      commissionDay,
      commission12h,
      commissionPercent: pct,
    };
  }

  const commissionDay = clampMoney(input.commissionDay);
  const commission12h = clampMoney(input.commission12h);
  return {
    rateDay: clampMoney(investorRateDay + commissionDay),
    rate12h: clampMoney(investorRate12h + commission12h),
    investorRateDay,
    investorRate12h,
    commissionMode: 'PKR',
    commissionDay,
    commission12h,
    commissionPercent: null,
  };
}

/** Rent for a period: whole days (24h) or 12-hour shifts, rounded up. */
export function rentForRates(
  v: { rateDay: number; rate12h: number },
  durationType: string,
  start: Date,
  end: Date,
): { units: number; rent: number } {
  const hours = Math.max(0, (end.getTime() - start.getTime()) / HOUR_MS);
  if (hours <= 0) return { units: 0, rent: 0 };
  if (durationType === '12H') {
    const units = Math.ceil(hours / 12 - 1e-9);
    return { units, rent: units * v.rate12h };
  }
  const units = Math.ceil(hours / 24 - 1e-9);
  return { units, rent: units * v.rateDay };
}

/**
 * Compute investor share for a single booking.
 * Priority:
 *  1) Stored booking `investorAmount` snapshot (set when the booking was saved under split pricing).
 *  2) Car's split rates (`investorRateDay` / `investorRate12h`), scaled if the booking's `rentAmount` was from an earlier rate.
 *  3) Legacy fallback: `round(totalAmount * investorSharePercent / 100)`.
 */
export function computeBookingInvestorShare(params: {
  vehicle: Pick<VehiclePricingLike, 'investorId' | 'rateDay' | 'rate12h' | 'investorRateDay' | 'investorRate12h'>;
  booking: {
    durationType: string;
    startAt: Date;
    endAt: Date;
    rentAmount: number;
    totalAmount: number;
    investorAmount?: number | null;
  };
  investorSharePercent: number;
}): { share: number; usesPerCarRate: boolean } {
  const { vehicle, booking, investorSharePercent } = params;

  if (booking.investorAmount !== null && booking.investorAmount !== undefined) {
    return { share: booking.investorAmount, usesPerCarRate: true };
  }

  if (hasCarSplit(vehicle)) {
    const invRate = { rateDay: vehicle.investorRateDay!, rate12h: vehicle.investorRate12h! };
    const invRent = rentForRates(invRate, booking.durationType, booking.startAt, booking.endAt).rent;
    const expectedRent = rentForRates(vehicle, booking.durationType, booking.startAt, booking.endAt).rent;
    if (expectedRent > 0 && booking.rentAmount !== expectedRent) {
      return { share: Math.round((booking.rentAmount * invRent) / expectedRent), usesPerCarRate: true };
    }
    return { share: invRent, usesPerCarRate: true };
  }

  return {
    share: Math.round((booking.totalAmount * investorSharePercent) / 100),
    usesPerCarRate: false,
  };
}
