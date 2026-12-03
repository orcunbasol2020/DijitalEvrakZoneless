import { UrgencyDegreeEnum } from './urgencydegree.model';

/**
 * Gelen evrakın teslim süresi eşikleri (kayıttan itibaren). Yönetici Özeti ve Ana Sayfa'daki
 * yönetici paneli aynı kuralı kullanır:
 *   Yıldırım ve Günlüdür: kaydedildiği gün içinde,
 *   Acele, Çok Acele ve İvedi Süreli: 1 gün içinde,
 *   Normal ve belirtilmemiş: 3 gün içinde teslim alınmalı.
 */
export const SAME_DAY_URGENCY: ReadonlySet<number> = new Set<number>([
  UrgencyDegreeEnum.Lightning, UrgencyDegreeEnum.Dated,
]);
export const ONE_DAY_URGENCY: ReadonlySet<number> = new Set<number>([
  UrgencyDegreeEnum.VeryUrgent, UrgencyDegreeEnum.Urgent, UrgencyDegreeEnum.UrgentTimeLimited,
]);
export const NORMAL_LIMIT_DAYS = 3;

const DAY_MS = 86_400_000;

/** Normal dışındaki ivedilikler (süresi 1 günden kısa olanlar) */
export function isUrgentDegree(urgency: number | null | undefined): boolean {
  return urgency != null && (SAME_DAY_URGENCY.has(urgency) || ONE_DAY_URGENCY.has(urgency));
}

/** Kayıt tarihine göre teslim süresi aşıldı mı (teslim durumuna bakmaz; çağıran bekleyenlere uygular) */
export function isDeliveryOverdue(urgency: number | null | undefined, createdDate: Date | null, now: Date = new Date()): boolean {
  if (!createdDate) return false;
  if (urgency != null && SAME_DAY_URGENCY.has(urgency)) {
    return createdDate < new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  const limitDays = urgency != null && ONE_DAY_URGENCY.has(urgency) ? 1 : NORMAL_LIMIT_DAYS;
  return now.getTime() - createdDate.getTime() > limitDays * DAY_MS;
}
