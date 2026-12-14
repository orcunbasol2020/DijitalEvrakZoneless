import { DocumentTransactionModel } from './documenttransaction.model';

// Gelen evrak süreç akışı (işlem geçmişi) kuralları: Süreçler sayfası ve Gelen Evraklar
// listesindeki Süreç popup'ı aynı adım gruplamasını, ikonları ve renkleri kullanır.

export type ProcessTone = 'info' | 'success' | 'warning' | 'neutral' | 'publish' | 'danger';

// Sürecin kilometre taşı sayılan adımları; diğer adımlardan daha belirgin çizilir.
export type ProcessMilestone = 'publish' | 'deliver' | 'archive';

// Zaman çizelgesindeki bir satır: ana işlem + ona bağlı alt işlemler.
export interface ProcessStep {
  t: DocumentTransactionModel;
  children: DocumentTransactionModel[];
}

// İşlem türüne göre zaman çizelgesi düğümünün ikonu ve rengi.
// 1 Ön Kayıt, 6 Zimmet, 7 Teslim, 8 OCR, 9 Birim Arşivi, 17 Şerhli Kabul,
// 19 Atlas Aktarımı Hatalı, 20 Ek Yükleme, 21 Ek Silme, 22 Evrak Biriminde Yerinde Teslim Alındı,
// 23 Ön Kayıt Silindi, 24 Evrak Silindi (yönetici, yayınlanmamış evrak), 25 Otomatik Zimmet Yapılamadı (birimde
// Birim Evrak Sorumlusu yok), 26 Ön Kayda Döndürüldü; diğerleri varsayılan. Adlar backend'den (transactionTypeName) gelir.
const TYPE_STYLE: Record<number, { icon: string; tone: ProcessTone }> = {
  1: { icon: 'app_registration', tone: 'info' },
  6: { icon: 'contract_edit', tone: 'info' },
  7: { icon: 'task_alt', tone: 'success' },
  8: { icon: 'document_scanner', tone: 'warning' },
  9: { icon: 'assured_workload', tone: 'neutral' },
  17: { icon: 'rule', tone: 'warning' },
  19: { icon: 'cloud_off', tone: 'danger' },
  20: { icon: 'attach_file_add', tone: 'info' },
  21: { icon: 'link_off', tone: 'neutral' },
  22: { icon: 'how_to_reg', tone: 'success' },
  23: { icon: 'delete', tone: 'danger' },
  24: { icon: 'delete_forever', tone: 'danger' },
  25: { icon: 'person_off', tone: 'warning' },
  26: { icon: 'settings_backup_restore', tone: 'warning' },
};

// Kilometre taşları hem bilinen tür numarasından hem de backend'in gönderdiği işlem
// adından (transactionTypeName) tanınır. Adı "yayın" içeren her işlem (10 Yayınla)
// yayınlama sayılır; 18 Atlas'a Aktarıldı adında "yayın" geçmediği için numarasıyla tanınır.
const MILESTONE_BY_TYPE: Record<number, ProcessMilestone> = {
  7: 'deliver',
  9: 'archive',
  18: 'publish',
};

// Adında "teslim" geçse de kilometre taşı sayılmayan türler: 22 Teslim Alındı / Devir Alındı kaydının yanına
// yazılan "yerinde onaylandı" notudur, teslim adımını ikinci kez çizmemeli.
const NON_MILESTONE_TYPES = new Set([22]);

const MILESTONE_BY_NAME: Array<{ pattern: RegExp; kind: ProcessMilestone }> = [
  { pattern: /yay[ıi]n/i, kind: 'publish' },
  { pattern: /teslim/i, kind: 'deliver' },
  { pattern: /ar[şs]iv/i, kind: 'archive' },
];

const MILESTONE_STYLE: Record<ProcessMilestone, { icon: string; tone: ProcessTone }> = {
  publish: { icon: 'verified', tone: 'publish' },
  deliver: { icon: 'task_alt', tone: 'success' },
  archive: { icon: 'assured_workload', tone: 'neutral' },
};

const ZIMMET_TYPE = 6;
const UPDATED_TYPE = 3;
/** Otomatik zimmet denendi ama yapılamadı: zimmet gibi yayınlamanın alt adımı olarak çizilir */
const AUTO_ZIMMET_FAILED_TYPE = 25;

// Yayınlamanın hemen ardından bu süre içinde oluşan zimmet, yayınlama ile birlikte
// otomatik açılmış sayılır ve ayrı bir adım yerine yayınlamanın alt adımı olarak çizilir.
const AUTO_ZIMMET_WINDOW_MS = 5 * 60 * 1000;

// Adımın kilometre taşı türü; kilometre taşı değilse null.
export function processMilestoneKind(t: DocumentTransactionModel): ProcessMilestone | null {
  if (NON_MILESTONE_TYPES.has(t.transactionType)) return null;
  const byType = MILESTONE_BY_TYPE[t.transactionType];
  if (byType) return byType;
  const name = t.transactionTypeName ?? '';
  return MILESTONE_BY_NAME.find(m => m.pattern.test(name))?.kind ?? null;
}

export function processTypeIcon(t: DocumentTransactionModel): string {
  const kind = processMilestoneKind(t);
  if (kind) return MILESTONE_STYLE[kind].icon;
  return TYPE_STYLE[t.transactionType]?.icon ?? 'radio_button_checked';
}

export function processTypeTone(t: DocumentTransactionModel): ProcessTone {
  const kind = processMilestoneKind(t);
  if (kind) return MILESTONE_STYLE[kind].tone;
  return TYPE_STYLE[t.transactionType]?.tone ?? 'neutral';
}

// Kişi satırındaki küçük etiket: işlem türüne göre rolü.
export function processPersonLabel(t: DocumentTransactionModel): string {
  // 18/19 (Atlas aktarımı) kayıtlarının kullanıcısı evrakı en son yayınlayan kişidir
  if (processMilestoneKind(t) === 'publish' || t.transactionType === 19) return 'Yayınlayan';
  const type = t.transactionType;
  if (type === 1) return 'Kaydeden';
  if (type === 6) return 'Zimmet Sahibi';
  if (type === 9) return 'Arşivleyen';
  if (type === 17) return 'Kabul Eden';
  if (type === 20) return 'Yükleyen';
  if (type === 21) return 'Silen';
  if (type === 22) return 'Teslim Alan';
  // Kullanıcı alanı: zimmetin kaldığı kişi (mevcut zimmet sahibi)
  if (type === AUTO_ZIMMET_FAILED_TYPE) return 'Zimmet Sahibi';
  return 'Kullanıcı';
}

// İşlemler eskiden yeniye sıralanır (çizelge yukarıdan aşağı akar);
// "Güncellendi" (3) kayıtları akışta gösterilmez.
export function sortProcessTransactions(list: DocumentTransactionModel[] | null | undefined): DocumentTransactionModel[] {
  return (list ?? [])
    .filter(t => t.transactionType !== UPDATED_TYPE)
    .sort((a, b) => new Date(a.createdDate).getTime() - new Date(b.createdDate).getTime());
}

// İşlemler adımlara gruplanır: yayınlamayı kısa süre içinde izleyen zimmet
// (otomatik zimmet) yayınlama adımının altına alınır; diğer işlemler tek başına adımdır.
export function buildProcessSteps(list: DocumentTransactionModel[]): ProcessStep[] {
  const result: ProcessStep[] = [];
  for (const t of list) {
    const prev = result[result.length - 1];
    if (prev && isAutoZimmetOf(prev, t)) {
      prev.children.push(t);
      continue;
    }
    result.push({ t, children: [] });
  }
  return result;
}

function isAutoZimmetOf(step: ProcessStep, t: DocumentTransactionModel): boolean {
  if (t.transactionType !== ZIMMET_TYPE && t.transactionType !== AUTO_ZIMMET_FAILED_TYPE) return false;
  if (processMilestoneKind(step.t) !== 'publish') return false;
  // Yayınlama adımının altında zaten bir zimmet varsa ikinci zimmet ayrı adım olur.
  if (step.children.length) return false;
  const diff = new Date(t.createdDate).getTime() - new Date(step.t.createdDate).getTime();
  return diff >= 0 && diff <= AUTO_ZIMMET_WINDOW_MS;
}
