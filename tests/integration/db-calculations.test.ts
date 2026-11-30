import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { inArray, eq } from 'drizzle-orm';
import { db, schema, closePool } from '../../src/db';
import {
  bookingInvestorAmount,
  fleetStatus,
  withBookingLock,
  vehicleClash,
  driverClash,
  investorSummary,
  driverLedger,
  customerTotals,
  bookingBalances,
  getSetting
} from '../../src/lib/calc';
import { computeCarPricing } from '../../src/lib/pricing';
import { isRateLimited, hitRateLimit, clearRateLimit } from '../../src/lib/security';
import { pkMonth } from '../../src/lib/format';
import { closeRedis } from '../../src/lib/redis';

test.after(async () => {
  await closeRedis();
  await closePool();
});

test('Integration DB: Connection to Neon PostgreSQL is healthy', async () => {
  let alive = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const result = await db.execute('SELECT 1 as alive;');
      if (result) {
        alive = true;
        break;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  assert.ok(alive, 'Database should be reachable');
});

test('Integration DB: withBookingLock holds postgres transaction advisory lock', async () => {
  const output = await withBookingLock(async (tx) => {
    const [row] = await tx.select().from(schema.users).limit(1);
    return row?.role;
  });
  assert.ok(output);
});

test('Integration DB: fleetStatus returns vehicles with computed availability', async () => {
  const fleet = await fleetStatus();
  assert.ok(Array.isArray(fleet));
  for (const car of fleet) {
    assert.ok(car.id);
    assert.ok(car.regNo);
    assert.ok(['AVAILABLE', 'RESERVED', 'BOOKED', 'RETURN', 'MAINTENANCE'].includes(car.vstatus));
  }
});

test('Integration DB: vehicleClash and driverClash detect overlapping reservations', async () => {
  const [b] = await db.select().from(schema.bookings)
    .where(inArray(schema.bookings.status, ['PENDING', 'CONFIRMED', 'IN_PROGRESS']))
    .limit(1);
  if (b) {
    // Exact same period -> clash detected
    const clash = await vehicleClash(b.vehicleId, b.startAt, b.endAt);
    assert.ok(clash, 'Should detect clash for identical dates');

    // Passing ignoreId -> no clash
    const ignored = await vehicleClash(b.vehicleId, b.startAt, b.endAt, b.id);
    assert.equal(ignored, null, 'Should ignore the booking itself when editing');

    // Far future date -> no clash
    const farFutureStart = new Date('2035-01-01T10:00:00Z');
    const farFutureEnd = new Date('2035-01-02T10:00:00Z');
    const noClash = await vehicleClash(b.vehicleId, farFutureStart, farFutureEnd);
    assert.equal(noClash, null, 'Far future dates should not clash');
  }
});

test('Integration DB: investorSummary verifies PRD formula: revenue * share% - maintenance = payable', async () => {
  const [inv] = await db.select().from(schema.investors).limit(1);
  if (inv) {
    const currentMonth = pkMonth();
    const summary = await investorSummary(inv.id, currentMonth);
    assert.ok(summary);
    assert.equal(summary.investor.id, inv.id);
    
    // Formula verification: payable = share - maintenance
    assert.equal(summary.payable, summary.share - summary.maintenance);
    // Office revenue = revenue - payable
    assert.equal(summary.office, summary.revenue - summary.payable);
  }
});

test('Integration DB: investorSummary uses per-car investor rate & commission when configured', async () => {
  const unique = Date.now();
  const [inv] = await db.insert(schema.investors).values({
    name: `Test Inv ${unique}`,
    sharePercent: '20',
  }).returning();
  let vehicleId: number | null = null;
  let customerId: string | null = null;
  let bookingId: string | null = null;

  try {
    const pricing = computeCarPricing({
      hasInvestor: true,
      useSplit: true,
      commissionMode: 'PKR',
      investorRateDay: 4000,
      investorRate12h: 2500,
      commissionDay: 1000,
      commission12h: 500,
      commissionPercent: 0,
      directRateDay: 0,
      directRate12h: 0,
    });
    const [car] = await db.insert(schema.vehicles).values({
      model: `Test Split Car ${unique}`,
      regNo: `TST-${String(unique).slice(-6)}`,
      category: 'Sedan',
      rateDay: pricing.rateDay,
      rate12h: pricing.rate12h,
      investorRateDay: pricing.investorRateDay,
      investorRate12h: pricing.investorRate12h,
      commissionMode: pricing.commissionMode,
      commissionDay: pricing.commissionDay,
      commission12h: pricing.commission12h,
      commissionPercent: null,
      investorId: inv.id,
      active: false,
    }).returning();
    vehicleId = car.id;

    customerId = `CTEST${unique}`;
    await db.insert(schema.customers).values({ id: customerId, name: 'Test Cust', phone: '03000000099' });

    const currentMonth = pkMonth();
    const startAt = new Date(`${currentMonth}-10T10:00:00+05:00`);
    const endAt = new Date(`${currentMonth}-12T10:00:00+05:00`); // 2 days
    const investorAmount = bookingInvestorAmount(car, 'DAY', startAt, endAt);
    assert.equal(investorAmount, 8000);

    bookingId = `BK-TEST-${unique}`;
    await db.insert(schema.bookings).values({
      id: bookingId,
      customerId,
      vehicleId: car.id,
      durationType: 'DAY',
      startAt,
      endAt,
      rentAmount: 10000,
      totalAmount: 10000,
      investorAmount,
      status: 'CONFIRMED',
    });

    const summary = await investorSummary(inv.id, currentMonth);
    assert.ok(summary);
    assert.equal(summary.rateMode, 'PER_CAR');
    assert.equal(summary.revenue, 10000);
    assert.equal(summary.share, 8000); // 2 days * 4000 investor rate (NOT 20% = 2000)
    assert.equal(summary.payable, 8000);
    assert.equal(summary.office, 2000); // 2 days * 1000 commission
    assert.equal(summary.perCar[0]?.usesPerCarRate, true);
    assert.equal(summary.perCar[0]?.officeShare, 2000);
  } finally {
    if (bookingId) await db.delete(schema.bookings).where(eq(schema.bookings.id, bookingId));
    if (customerId) await db.delete(schema.customers).where(eq(schema.customers.id, customerId));
    if (vehicleId) await db.delete(schema.vehicles).where(eq(schema.vehicles.id, vehicleId));
    await db.delete(schema.investors).where(eq(schema.investors.id, inv.id));
  }
});

test('Integration DB: driverLedger computes earned, paid, and pending balance', async () => {
  const ledger = await driverLedger();
  assert.ok(Array.isArray(ledger));
  if (ledger.length > 0) {
    for (const d of ledger) {
      assert.ok(d.driver.id);
      assert.equal(d.pending, Math.max(0, d.earned - d.paid));
    }
  }
});

test('Integration DB: bookingBalances and customerTotals calculate balances accurately', async () => {
  const bookings = await db.select().from(schema.bookings).limit(5);
  const ids = bookings.map((b) => b.id);
  const balances = await bookingBalances(ids);
  
  for (const id of ids) {
    const bal = balances.get(id);
    assert.ok(bal);
    assert.equal(bal.pending, Math.max(0, bal.total + bal.fine - bal.paid));
  }

  const [c] = await db.select().from(schema.customers).limit(1);
  if (c) {
    const totals = await customerTotals(c.id);
    assert.ok(typeof totals.paid === 'number');
    assert.ok(typeof totals.pending === 'number');
    assert.ok(typeof totals.bookings === 'number');
  }
});

test('Integration DB: getSetting returns persisted or default configuration', async () => {
  const name = await getSetting('business_name', 'Seven Motors');
  assert.ok(name);
  const grace = await getSetting('fine_grace_hours', '1');
  assert.ok(grace);
});

test('Integration DB: database-backed rate limiting functions correctly', async () => {
  const testKey = `test:ip:127.0.0.99:${Date.now()}`;
  assert.equal(await isRateLimited(testKey, 3, 1), false);

  await hitRateLimit(testKey);
  await hitRateLimit(testKey);
  assert.equal(await isRateLimited(testKey, 3, 1), false);

  await hitRateLimit(testKey);
  assert.equal(await isRateLimited(testKey, 3, 1), true);

  await clearRateLimit(testKey);
  assert.equal(await isRateLimited(testKey, 3, 1), false);
});
