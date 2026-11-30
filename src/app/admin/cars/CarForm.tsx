'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, Calculator } from 'lucide-react';
import { ImageInput, Submit } from '@/components/client';
import { Field } from '@/components/ui';
import { pkr } from '@/lib/format';
import {
  clampCommissionPercent,
  computeCarPricing,
  effectiveCommissionPercent,
  hasCarSplit,
  type CommissionMode,
} from '@/lib/pricing';

interface InvestorOption {
  id: number;
  name: string;
  sharePercent: string;
}

interface CategoryOption {
  id: number;
  name: string;
}

export interface EditableVehicle {
  id: number;
  model: string;
  chassisNo: string | null;
  regNo: string;
  color: string | null;
  category: string;
  rateDay: number;
  rate12h: number;
  investorRateDay: number | null;
  investorRate12h: number | null;
  commissionMode: string;
  commissionDay: number;
  commission12h: number;
  commissionPercent: string | null;
  meterReading: number;
  photoId: string | null;
  cardPhotoId: string | null;
  investorId: number | null;
}

interface CarFormProps {
  action: (fd: FormData) => void | Promise<void>;
  investors: InvestorOption[];
  categories: CategoryOption[];
  editing: EditableVehicle | null;
  err?: string;
  closeHref: string;
  labels: { cancel: string; save: string; add: string };
}

function numVal(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function CarForm({ action, investors, categories, editing, err, closeHref, labels }: CarFormProps) {
  const initialInvestorId = editing?.investorId ? String(editing.investorId) : '';
  const initialHasSplit = editing ? hasCarSplit(editing) : false;

  const [investorId, setInvestorId] = useState(initialInvestorId);
  const [useSplit, setUseSplit] = useState(initialHasSplit);
  const [commissionMode, setCommissionMode] = useState<CommissionMode>(
    editing?.commissionMode === 'PERCENT' ? 'PERCENT' : 'PKR',
  );

  const [investorRateDay, setInvestorRateDay] = useState(
    editing?.investorRateDay !== null && editing?.investorRateDay !== undefined ? String(editing.investorRateDay) : '',
  );
  const [investorRate12h, setInvestorRate12h] = useState(
    editing?.investorRate12h !== null && editing?.investorRate12h !== undefined ? String(editing.investorRate12h) : '',
  );
  const [commissionDay, setCommissionDay] = useState(
    editing && initialHasSplit ? String(editing.commissionDay ?? 0) : '0',
  );
  const [commission12h, setCommission12h] = useState(
    editing && initialHasSplit ? String(editing.commission12h ?? 0) : '0',
  );
  const [commissionPercent, setCommissionPercent] = useState(
    editing?.commissionPercent !== null && editing?.commissionPercent !== undefined ? String(Number(editing.commissionPercent)) : '20',
  );
  const [directRateDay, setDirectRateDay] = useState(editing ? String(editing.rateDay) : '');
  const [directRate12h, setDirectRate12h] = useState(editing ? String(editing.rate12h) : '');
  const [meterReading, setMeterReading] = useState(String(editing?.meterReading ?? 0));

  const hasInvestor = investorId !== '';
  const selectedInvestor = investors.find((i) => String(i.id) === investorId) ?? null;
  const isLegacySameInvestor = Boolean(
    editing && editing.investorId && String(editing.investorId) === investorId && !hasCarSplit(editing),
  );
  const splitActive = hasInvestor && useSplit;

  const preview = computeCarPricing({
    hasInvestor,
    useSplit: splitActive,
    commissionMode,
    investorRateDay: numVal(investorRateDay),
    investorRate12h: numVal(investorRate12h),
    commissionDay: numVal(commissionDay),
    commission12h: numVal(commission12h),
    commissionPercent: clampCommissionPercent(numVal(commissionPercent)),
    directRateDay: numVal(directRateDay),
    directRate12h: numVal(directRate12h),
  });

  const handleInvestorChange = (nextId: string) => {
    setInvestorId(nextId);
    if (!nextId) {
      setUseSplit(false);
      return;
    }
    const legacyUnchanged = Boolean(editing && editing.investorId && String(editing.investorId) === nextId && !hasCarSplit(editing));
    setUseSplit(!legacyUnchanged);
  };

  const handleModeSwitch = (nextMode: CommissionMode) => {
    if (nextMode === commissionMode) return;
    if (nextMode === 'PKR') {
      setCommissionDay(String(preview.commissionDay));
      setCommission12h(String(preview.commission12h));
    } else {
      const derived = effectiveCommissionPercent(numVal(investorRateDay), numVal(commissionDay));
      if (derived !== null && Number.isFinite(derived)) {
        setCommissionPercent(String(derived));
      }
    }
    setCommissionMode(nextMode);
  };

  const dayPct = effectiveCommissionPercent(preview.investorRateDay ?? 0, preview.commissionDay);
  const shiftPct = effectiveCommissionPercent(preview.investorRate12h ?? 0, preview.commission12h);

  return (
    <form action={action} className="space-y-5">
      {editing && <input type="hidden" name="id" value={editing.id} />}
      <input type="hidden" name="pricingMode" value={splitActive ? 'SPLIT' : 'DIRECT'} />
      <input type="hidden" name="commissionMode" value={commissionMode} />
      {err && <p role="alert" className="rounded-xl bg-bad-soft px-4 py-2 text-sm text-bad">{err}</p>}

      <p className="text-sm font-medium text-navy">Vehicle details</p>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Vehicle model" required>
          <input name="model" required defaultValue={editing?.model} placeholder="e.g. Corolla 2023" className="input" />
        </Field>
        <Field label="Chassis no (optional)">
          <input name="chassisNo" defaultValue={editing?.chassisNo ?? ''} className="input" />
        </Field>
        <Field label="Registration number" required>
          <input name="regNo" required defaultValue={editing?.regNo} placeholder="e.g. LEA-1234" className="input" />
        </Field>
        <Field label="Colour">
          <input name="color" defaultValue={editing?.color ?? ''} placeholder="e.g. White" className="input" />
        </Field>
        <Field label="Category" required>
          <select name="category" defaultValue={editing?.category ?? 'Sedan'} className="input">
            {categories.map((c) => <option key={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Investor (owner)">
          <select
            name="investorId"
            value={investorId}
            onChange={(e) => handleInvestorChange(e.target.value)}
            className="input"
          >
            <option value="">Company owned</option>
            {investors.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} ({Number(i.sharePercent)}% default share)
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="space-y-4 rounded-2xl border border-line bg-panel2/50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium text-navy">
              {splitActive ? 'Investor payout & your commission' : 'Pricing & meter'}
            </p>
            {splitActive && selectedInvestor && (
              <p className="text-xs text-muted">
                Enter what {selectedInvestor.name} receives and your commission. Customer sees the combined total on the landing page.
              </p>
            )}
          </div>

          {hasInvestor && isLegacySameInvestor && (
            <div className="inline-flex rounded-lg border border-line bg-panel p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setUseSplit(true)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${splitActive ? 'bg-navy text-white' : 'text-ink2 hover:text-ink'}`}
              >
                Investor + Commission split
              </button>
              <button
                type="button"
                onClick={() => setUseSplit(false)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${!splitActive ? 'bg-navy text-white' : 'text-ink2 hover:text-ink'}`}
              >
                Legacy {Number(selectedInvestor?.sharePercent ?? 50)}% share
              </button>
            </div>
          )}

          {splitActive && (
            <div className="inline-flex rounded-lg border border-line bg-panel p-0.5 text-xs" role="group" aria-label="Commission mode">
              <button
                type="button"
                aria-pressed={commissionMode === 'PKR'}
                onClick={() => handleModeSwitch('PKR')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${commissionMode === 'PKR' ? 'bg-navy text-white' : 'text-ink2 hover:text-ink'}`}
              >
                Fixed PKR
              </button>
              <button
                type="button"
                aria-pressed={commissionMode === 'PERCENT'}
                onClick={() => handleModeSwitch('PERCENT')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${commissionMode === 'PERCENT' ? 'bg-navy text-white' : 'text-ink2 hover:text-ink'}`}
              >
                Percentage (%)
              </button>
            </div>
          )}
        </div>

        {!splitActive ? (
          <>
            {isLegacySameInvestor && selectedInvestor && (
              <p className="rounded-xl border border-line bg-panel px-3 py-2 text-xs text-ink2">
                This car currently uses {selectedInvestor.name}&apos;s {Number(selectedInvestor.sharePercent)}% monthly revenue share. Switch to{' '}
                <button type="button" onClick={() => setUseSplit(true)} className="link">Investor + Commission split</button> to set exact payout and commission amounts.
              </p>
            )}
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Day rate (PKR)" required>
                <input
                  name="rateDay"
                  type="number"
                  min={1}
                  required
                  value={directRateDay}
                  onChange={(e) => setDirectRateDay(e.target.value)}
                  className="input font-mono"
                />
              </Field>
              <Field label="12-hour rate (PKR)" required>
                <input
                  name="rate12h"
                  type="number"
                  min={1}
                  required
                  value={directRate12h}
                  onChange={(e) => setDirectRate12h(e.target.value)}
                  className="input font-mono"
                />
              </Field>
              <Field label="Meter reading (km)">
                <input name="meterReading" type="number" min={0} value={meterReading} onChange={(e) => setMeterReading(e.target.value)} className="input font-mono" />
              </Field>
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Investor gets / day (PKR)" required>
                <input
                  name="investorRateDay"
                  type="number"
                  min={0}
                  required
                  placeholder={editing ? `Current total: ${editing.rateDay}` : 'e.g. 4000'}
                  value={investorRateDay}
                  onChange={(e) => setInvestorRateDay(e.target.value)}
                  className="input font-mono"
                />
              </Field>

              {commissionMode === 'PKR' ? (
                <Field label="Your commission / day (PKR)" required>
                  <input
                    name="commissionDay"
                    type="number"
                    min={0}
                    required
                    placeholder="e.g. 1000"
                    value={commissionDay}
                    onChange={(e) => setCommissionDay(e.target.value)}
                    className="input font-mono"
                  />
                </Field>
              ) : (
                <Field label="Your commission (%)" required>
                  <input
                    name="commissionPercent"
                    type="number"
                    min={0}
                    max={999.99}
                    step="0.01"
                    required
                    placeholder="e.g. 20"
                    value={commissionPercent}
                    onChange={(e) => setCommissionPercent(e.target.value)}
                    className="input font-mono"
                  />
                </Field>
              )}

              <div className="rounded-xl border border-navy/25 bg-navy-soft px-3.5 py-2.5">
                <p className="text-xs font-medium text-navy">Landing page day price</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">{pkr(preview.rateDay)}</p>
                <p className="text-[11px] text-ink2">
                  {pkr(preview.investorRateDay ?? 0)} + {pkr(preview.commissionDay)}
                  {dayPct !== null ? ` (+${dayPct}%)` : ''}
                </p>
              </div>

              <Field label="Investor gets / 12h (PKR)" required>
                <input
                  name="investorRate12h"
                  type="number"
                  min={0}
                  required
                  placeholder={editing ? `Current total: ${editing.rate12h}` : 'e.g. 2500'}
                  value={investorRate12h}
                  onChange={(e) => setInvestorRate12h(e.target.value)}
                  className="input font-mono"
                />
              </Field>

              {commissionMode === 'PKR' ? (
                <Field label="Your commission / 12h (PKR)" required>
                  <input
                    name="commission12h"
                    type="number"
                    min={0}
                    required
                    placeholder="e.g. 500"
                    value={commission12h}
                    onChange={(e) => setCommission12h(e.target.value)}
                    className="input font-mono"
                  />
                </Field>
              ) : (
                <div className="rounded-xl border border-line bg-panel px-3.5 py-2.5">
                  <p className="text-xs font-medium text-ink2">Your 12h commission ({clampCommissionPercent(numVal(commissionPercent))}%)</p>
                  <p className="mt-1 font-mono text-base font-medium tabular-nums text-ok">+{pkr(preview.commission12h)}</p>
                  <p className="text-[11px] text-muted">Day commission: +{pkr(preview.commissionDay)}</p>
                </div>
              )}

              <div className="rounded-xl border border-navy/25 bg-navy-soft px-3.5 py-2.5">
                <p className="text-xs font-medium text-navy">Landing page 12h price</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">{pkr(preview.rate12h)}</p>
                <p className="text-[11px] text-ink2">
                  {pkr(preview.investorRate12h ?? 0)} + {pkr(preview.commission12h)}
                  {shiftPct !== null ? ` (+${shiftPct}%)` : ''}
                </p>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-[1fr_220px]">
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel px-4 py-3 text-xs">
                <Calculator size={16} className="shrink-0 text-navy" />
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    Investor ({selectedInvestor?.name}): <strong className="font-mono text-ink">{pkr(preview.investorRateDay ?? 0)}</strong>/d
                  </span>
                  <span className="text-muted">+</span>
                  <span className="text-ok">
                    Your commission: <strong className="font-mono">{pkr(preview.commissionDay)}</strong>/d
                  </span>
                  <ArrowRight size={13} className="text-muted" />
                  <span className="text-navy">
                    Customer pays: <strong className="font-mono">{pkr(preview.rateDay)}</strong>/d · <strong className="font-mono">{pkr(preview.rate12h)}</strong>/12h
                  </span>
                </div>
              </div>
              <Field label="Meter reading (km)">
                <input name="meterReading" type="number" min={0} value={meterReading} onChange={(e) => setMeterReading(e.target.value)} className="input font-mono" />
              </Field>
            </div>
          </>
        )}
      </div>

      <p className="text-sm font-medium text-navy">Photos</p>
      <div className="grid gap-4 md:grid-cols-2">
        <ImageInput name="photo" label="Vehicle photo" required current={editing?.photoId} />
        <ImageInput name="cardPhoto" label="Car card photo (shown to customers)" current={editing?.cardPhotoId} />
      </div>

      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Link href={closeHref} className="btn-ghost">{labels.cancel}</Link>
        <Submit>{editing ? labels.save : labels.add}</Submit>
      </div>
    </form>
  );
}
