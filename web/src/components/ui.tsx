import type { ReactNode } from 'react';

/** Shared building blocks of the device screens (same slate / sky look as Settings). */

export const INPUT =
  'w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:opacity-50';
export const PRIMARY =
  'rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-50 cursor-pointer';
export const SECONDARY =
  'rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50 cursor-pointer';
export const DANGER =
  'rounded-lg bg-rose-500 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-400 disabled:opacity-50 cursor-pointer';

export function PageHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div>
      <h2 className="text-2xl font-bold tracking-tight text-white">{title}</h2>
      <p className="text-sm text-slate-400 mt-1">{subtitle}</p>
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">{label}</span>
      {children}
      {error ? (
        <span role="alert" className="block text-xs text-rose-400 mt-1">
          {error}
        </span>
      ) : (
        hint && <span className="block text-xs text-slate-500 mt-1">{hint}</span>
      )}
    </label>
  );
}

export type Tone = 'ok' | 'warn' | 'error' | 'neutral';

const TONES: Record<Tone, string> = {
  ok: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20',
  warn: 'bg-amber-500/10 text-amber-400 border-amber-500/20',
  error: 'bg-rose-500/10 text-rose-400 border-rose-500/20',
  neutral: 'bg-slate-800 text-slate-300 border-slate-700',
};

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

export function Notice({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-lg border p-3 text-sm ${TONES[tone]}`}>
      {children}
    </div>
  );
}

export function Panel({
  title,
  description,
  badge,
  children,
}: {
  title: string;
  description?: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-xl border border-slate-800 bg-slate-900 p-5 shadow-sm space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">{title}</h3>
          {description && <p className="text-sm text-slate-400 mt-1">{description}</p>}
        </div>
        {badge}
      </div>
      {children}
    </section>
  );
}

/** A card for a feature this firmware does not offer: shown instead of hiding the item. */
export function Unavailable({ title, reason, children }: { title: string; reason: string; children?: ReactNode }) {
  return (
    <Panel title={title} badge={<Badge tone="neutral">Indisponível</Badge>}>
      <p className="text-sm text-slate-400">{reason}</p>
      {children}
    </Panel>
  );
}

export function Loading() {
  return <div className="p-8 text-center text-sm text-slate-400">Carregando...</div>;
}

export function Meter({ used, max, label }: { used: number; max: number; label: string }) {
  const percent = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={used}
      className="h-2 w-full rounded-full bg-slate-800 overflow-hidden"
    >
      <div className="h-full rounded-full bg-sky-500" style={{ width: `${percent}%` }} />
    </div>
  );
}
