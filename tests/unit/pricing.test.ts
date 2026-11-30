import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampCommissionPercent,
  computeBookingInvestorShare,
  computeCarPricing,
  effectiveCommissionPercent,
  hasCarSplit,
} from '../../src/lib/pricing';

test('Pricing: fixed PKR commission adds investor rate + commission for day and 12h', () => {
  const res = computeCarPricing({
    hasInvestor: true,
    useSplit: true,
    commissionMode: 'PKR',
    investorRateDay: 4000,
    investorRate12h: 2500,
    commissionDay: 1000,
    commission12h: 500,
    commissionPercent: 99, // ignored in PKR mode
    directRateDay: 1234,
    directRate12h: 999,
  });

  assert.deepEqual(res, {
    rateDay: 5000,
    rate12h: 3000,
    investorRateDay: 4000,
    investorRate12h: 2500,
    commissionMode: 'PKR',
    commissionDay: 1000,
    commission12h: 500,
    commissionPercent: null,
  });
});

test('Pricing: percentage commission calculates PKR commission and combined customer rates', () => {
  const res = computeCarPricing({
    hasInvestor: true,
    useSplit: true,
    commissionMode: 'PERCENT',
    investorRateDay: 8000,
    investorRate12h: 5000,
    commissionDay: 0,
    commission12h: 0,
    commissionPercent: 12.5,
    directRateDay: 0,
    directRate12h: 0,
  });

  assert.deepEqual(res, {
    rateDay: 9000,
    rate12h: 5625,
    investorRateDay: 8000,
    investorRate12h: 5000,
    commissionMode: 'PERCENT',
    commissionDay: 1000,
    commission12h: 625,
    commissionPercent: 12.5,
  });
});

test('Pricing: company-owned or legacy direct mode clears split fields and uses direct rates', () => {
  const companyRes = computeCarPricing({
    hasInvestor: false,
    useSplit: true,
    commissionMode: 'PERCENT',
    investorRateDay: 4000,
    investorRate12h: 2500,
    commissionDay: 1000,
    commission12h: 500,
    commissionPercent: 25,
    directRateDay: 7500,
    directRate12h: 4500,
  });

  assert.deepEqual(companyRes, {
    rateDay: 7500,
    rate12h: 4500,
    investorRateDay: null,
    investorRate12h: null,
    commissionMode: 'PKR',
    commissionDay: 0,
    commission12h: 0,
    commissionPercent: null,
  });

  const legacyRes = computeCarPricing({
    hasInvestor: true,
    useSplit: false,
    commissionMode: 'PKR',
    investorRateDay: 4000,
    investorRate12h: 2500,
    commissionDay: 1000,
    commission12h: 500,
    commissionPercent: 25,
    directRateDay: 6000,
    directRate12h: 6000,
  });

  assert.deepEqual(legacyRes, {
    rateDay: 6000,
    rate12h: 6000,
    investorRateDay: null,
    investorRate12h: null,
    commissionMode: 'PKR',
    commissionDay: 0,
    commission12h: 0,
    commissionPercent: null,
  });
});

test('Pricing: helpers clampCommissionPercent, effectiveCommissionPercent, hasCarSplit', () => {
  assert.equal(clampCommissionPercent(-5), 0);
  assert.equal(clampCommissionPercent(12.345), 12.35);
  assert.equal(clampCommissionPercent(1200), 999.99);
  assert.equal(effectiveCommissionPercent(4000, 1000), 25);
  assert.equal(effectiveCommissionPercent(0, 1000), null);
  assert.equal(hasCarSplit({ investorId: 1, investorRateDay: 4000, investorRate12h: 2500 }), true);
  assert.equal(hasCarSplit({ investorId: null, investorRateDay: 4000, investorRate12h: 2500 }), false);
  assert.equal(hasCarSplit({ investorId: 1, investorRateDay: null, investorRate12h: 2500 }), false);
});

test('Pricing: computeBookingInvestorShare prioritizes booking snapshot, then car split, then % fallback', () => {
  const startAt = new Date('2026-11-01T10:00:00Z');
  const endAt = new Date('2026-11-03T10:00:00Z'); // 2 days

  // 1. Booking snapshot takes precedence even if car rates changed later
  const fromSnapshot = computeBookingInvestorShare({
    vehicle: { investorId: 2, rateDay: 7000, rate12h: 4000, investorRateDay: 5500, investorRate12h: 3000 },
    booking: { durationType: 'DAY', startAt, endAt, rentAmount: 10000, totalAmount: 10000, investorAmount: 8000 },
    investorSharePercent: 20,
  });
  assert.deepEqual(fromSnapshot, { share: 8000, usesPerCarRate: true });

  // 2. Car split rates used when booking snapshot is null & rent matches current rate
  const fromCarSplit = computeBookingInvestorShare({
    vehicle: { investorId: 2, rateDay: 5000, rate12h: 3000, investorRateDay: 4000, investorRate12h: 2500 },
    booking: { durationType: 'DAY', startAt, endAt, rentAmount: 10000, totalAmount: 10000, investorAmount: null },
    investorSharePercent: 20,
  });
  assert.deepEqual(fromCarSplit, { share: 8000, usesPerCarRate: true });

  // 3. Proportional scaling if booking had older rentAmount before rate change
  const scaled = computeBookingInvestorShare({
    vehicle: { investorId: 2, rateDay: 5000, rate12h: 3000, investorRateDay: 4000, investorRate12h: 2500 },
    booking: { durationType: 'DAY', startAt, endAt, rentAmount: 8000, totalAmount: 8000, investorAmount: null },
    investorSharePercent: 20,
  });
  assert.deepEqual(scaled, { share: 6400, usesPerCarRate: true });

  // 4. Legacy percentage fallback when car has no split rates
  const legacy = computeBookingInvestorShare({
    vehicle: { investorId: 2, rateDay: 4000, rate12h: 4000, investorRateDay: null, investorRate12h: null },
    booking: { durationType: 'DAY', startAt, endAt, rentAmount: 8000, totalAmount: 8000, investorAmount: null },
    investorSharePercent: 20,
  });
  assert.deepEqual(legacy, { share: 1600, usesPerCarRate: false });
});
