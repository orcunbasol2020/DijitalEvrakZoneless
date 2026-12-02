import { UrgencyDegreeEnum } from '../../models/urgencydegree.model';

// Raporlar ve Yönetici Özeti'nin ortak tarih ve ivedilik yardımcıları

export const DAY = 86_400_000;

export interface Range { from: Date | null; to: Date | null; }

/** İvedilik sırası ve renkleri: Yüksek Öncelikli Evraklar ile aynı tonlar */
export const URGENCY_ORDER = [
  UrgencyDegreeEnum.Lightning, UrgencyDegreeEnum.Dated, UrgencyDegreeEnum.VeryUrgent,
  UrgencyDegreeEnum.Urgent, UrgencyDegreeEnum.UrgentTimeLimited, UrgencyDegreeEnum.Normal,
];
export const URGENCY_COLORS: Record<number, string> = {
  [UrgencyDegreeEnum.Lightning]: '#dc2626',
  [UrgencyDegreeEnum.Dated]: '#ea580c',
  [UrgencyDegreeEnum.VeryUrgent]: '#d97706',
  [UrgencyDegreeEnum.Urgent]: '#f59e0b',
  [UrgencyDegreeEnum.UrgentTimeLimited]: '#a855f7',
  [UrgencyDegreeEnum.Normal]: '#94a3b8',
};

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, days: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + days);
  return r;
}

export function startOfWeek(d: Date): Date {
  const s = startOfDay(d);
  return addDays(s, -((s.getDay() + 6) % 7));
}

export function toInputDate(d: Date | null): string {
  if (!d) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function fromInputDate(value: string): Date | null {
  if (!value) return null;
  const [y, m, d] = value.split('-').map(Number);
  return y ? new Date(y, m - 1, d) : null;
}

export function inRange(date: Date | null, r: Range): boolean {
  if (!r.from && !r.to) return true;
  if (!date) return false;
  return (!r.from || date >= r.from) && (!r.to || date < r.to);
}

export function pct(part: number, total: number): number {
  return total ? Math.round((part / total) * 1000) / 10 : 0;
}

export function change(current: number, previous: number): number | null {
  if (!previous) return current ? null : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}
