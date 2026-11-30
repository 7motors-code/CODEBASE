'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '@/db';
import { requirePerm, log } from '@/lib/auth';
import { saveUpload } from '@/lib/files';
import { int, str, money, MONEY_MAX } from '@/lib/format';
import { clampCommissionPercent, computeCarPricing } from '@/lib/pricing';
import { oneOf, safeBack } from '@/lib/security';
import { cacheDelPattern } from '@/lib/redis';

function carErrorRedirect(id: number, msg: string): never {
  redirect(`/admin/cars?${id ? `edit=${id}` : 'new=1'}&err=${encodeURIComponent(msg)}`);
}

function revalidateFleetViews() {
  revalidatePath('/');
  revalidatePath('/portal');
  revalidatePath('/admin/cars');
  revalidatePath('/admin', 'layout');
}

export async function saveCar(fd: FormData) {
  const id = int(fd.get('id'));
  await requirePerm('cars', id ? 'edit' : 'create');
  const regNo = String(fd.get('regNo') ?? '').trim().toUpperCase();
  const model = String(fd.get('model') ?? '').trim();
  const investorIdRaw = int(fd.get('investorId'));
  const investorId = investorIdRaw > 0 ? investorIdRaw : null;
  if (investorId) {
    const [inv] = await db.select({ id: schema.investors.id }).from(schema.investors).where(eq(schema.investors.id, investorId));
    if (!inv) carErrorRedirect(id, 'Selected investor does not exist.');
  }

  const pricingMode = fd.get('pricingMode') === 'SPLIT' ? 'SPLIT' : 'DIRECT';
  const commissionMode = oneOf(fd.get('commissionMode'), ['PKR', 'PERCENT'] as const, 'PKR');
  const useSplit = Boolean(investorId && pricingMode === 'SPLIT');

  const rawInvDay = int(fd.get('investorRateDay'), -1);
  const rawInv12h = int(fd.get('investorRate12h'), -1);
  const rawCommDay = int(fd.get('commissionDay'), 0);
  const rawComm12h = int(fd.get('commission12h'), 0);
  const rawPct = Number(fd.get('commissionPercent') ?? 0);

  if (useSplit) {
    if (rawInvDay < 0 || rawInv12h < 0) carErrorRedirect(id, 'Please enter both investor day and 12-hour rates.');
    if (rawCommDay < 0 || rawComm12h < 0 || (commissionMode === 'PERCENT' && (!Number.isFinite(rawPct) || rawPct < 0))) {
      carErrorRedirect(id, 'Commission values cannot be negative.');
    }
    const boundedPct = clampCommissionPercent(rawPct);
    const estCommDay = commissionMode === 'PERCENT' ? Math.round((rawInvDay * boundedPct) / 100) : rawCommDay;
    const estComm12h = commissionMode === 'PERCENT' ? Math.round((rawInv12h * boundedPct) / 100) : rawComm12h;
    if (rawInvDay + estCommDay > MONEY_MAX || rawInv12h + estComm12h > MONEY_MAX) {
      carErrorRedirect(id, 'Combined customer price exceeds the maximum allowed amount.');
    }
  }

  const pricing = computeCarPricing({
    hasInvestor: Boolean(investorId),
    useSplit,
    commissionMode,
    investorRateDay: Math.max(0, rawInvDay),
    investorRate12h: Math.max(0, rawInv12h),
    commissionDay: Math.max(0, rawCommDay),
    commission12h: Math.max(0, rawComm12h),
    commissionPercent: clampCommissionPercent(rawPct),
    directRateDay: money(fd.get('rateDay')),
    directRate12h: money(fd.get('rate12h')),
  });

  const data = {
    model,
    chassisNo: str(fd.get('chassisNo')),
    regNo,
    color: str(fd.get('color')),
    category: String(fd.get('category') ?? 'Sedan'),
    rateDay: pricing.rateDay,
    rate12h: pricing.rate12h,
    investorRateDay: pricing.investorRateDay,
    investorRate12h: pricing.investorRate12h,
    commissionMode: pricing.commissionMode,
    commissionDay: pricing.commissionDay,
    commission12h: pricing.commission12h,
    commissionPercent: pricing.commissionPercent !== null ? String(pricing.commissionPercent) : null,
    meterReading: Math.max(0, int(fd.get('meterReading'))),
    investorId,
  };
  if (!data.model || !regNo || !data.rateDay || !data.rate12h) {
    carErrorRedirect(id, 'Model, registration number and both prices are required.');
  }
  const [dup] = await db.select({ id: schema.vehicles.id }).from(schema.vehicles).where(eq(schema.vehicles.regNo, regNo));
  if (dup && dup.id !== id) carErrorRedirect(id, `Registration number ${regNo} already exists.`);
  const photoId = await saveUpload(fd.get('photo'));
  const cardPhotoId = await saveUpload(fd.get('cardPhoto'));
  if (id) {
    await db.update(schema.vehicles).set({ ...data, ...(photoId ? { photoId } : {}), ...(cardPhotoId ? { cardPhotoId } : {}) }).where(eq(schema.vehicles.id, id));
    await log('update', 'vehicle', id, regNo);
  } else {
    const [v] = await db.insert(schema.vehicles).values({ ...data, photoId, cardPhotoId }).returning();
    await log('create', 'vehicle', v.id, regNo);
  }
  await cacheDelPattern('vehicles:*');
  revalidateFleetViews();
  redirect('/admin/cars');
}

export async function deleteCar(fd: FormData) {
  await requirePerm('cars', 'delete');
  const id = int(fd.get('id'));
  const [open] = await db.select({ id: schema.bookings.id }).from(schema.bookings)
    .where(and(eq(schema.bookings.vehicleId, id), inArray(schema.bookings.status, ['PENDING', 'CONFIRMED', 'IN_PROGRESS'])));
  if (open) redirect(`/admin/cars?err=${encodeURIComponent(`This car has an active booking (${open.id}). Finish or cancel it first.`)}`);
  const [any] = await db.select({ id: schema.bookings.id }).from(schema.bookings).where(eq(schema.bookings.vehicleId, id));
  // Cars with booking history are deactivated (kept for reports); never-used cars are deleted.
  if (any) await db.update(schema.vehicles).set({ active: false }).where(eq(schema.vehicles.id, id));
  else await db.delete(schema.vehicles).where(eq(schema.vehicles.id, id));
  await log(any ? 'deactivate' : 'delete', 'vehicle', id);
  await cacheDelPattern('vehicles:*');
  revalidateFleetViews();
  redirect('/admin/cars');
}

export async function restoreCar(fd: FormData) {
  await requirePerm('cars', 'edit');
  await db.update(schema.vehicles).set({ active: true }).where(eq(schema.vehicles.id, int(fd.get('id'))));
  await cacheDelPattern('vehicles:*');
  revalidateFleetViews();
  redirect('/admin/cars?show=inactive');
}

export async function addLookup(fd: FormData) {
  await requirePerm('cars', 'create');
  const kind = oneOf(fd.get('kind'), ['CAR_CATEGORY', 'MAINT_TYPE', 'DAMAGE_TYPE', 'EXPENSE_CATEGORY', 'BOOKING_TYPE'] as const, 'CAR_CATEGORY');
  const name = String(fd.get('name') ?? '').trim().slice(0, 60);
  if (name) await db.insert(schema.lookups).values({ kind, name }).onConflictDoNothing();
  revalidatePath('/admin', 'layout');
  redirect(safeBack(fd.get('back'), '/admin'));
}
