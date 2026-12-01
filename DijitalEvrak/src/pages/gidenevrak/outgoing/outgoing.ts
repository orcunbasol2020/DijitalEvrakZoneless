import { DepartmentId, idKey } from '../../../models/ids';
import {
  ChangeDetectionStrategy,
  Component,
  signal,
  ViewEncapsulation,
  computed,
  inject,
  effect,
  HostListener
} from '@angular/core';
import { Router } from '@angular/router';
import GenericModel from '../../../../components/generic-model/generic-model';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { FlexiToastService } from 'flexi-toast';
import { OutgoingDocumentService } from '../../../services/outgoingdocument';
import { OutgoingDocumentModel } from '../../../models/outgoingdocument.model';
import { distributionRecipientName } from '../../../models/outgoingdocumentdistribution.model';
import { OutgoingDocumentAllocation } from '../../../services/outgoingdocumentallocation';
import { OutgoingDocumentAllocationModel } from '../../../models/outgoingdocumentallocation.model';
import { AllocationStatusEnum, AllocationStatusLabels } from '../../../models/allocationstatus.model';
import { ZimmetStateService } from '../../../services/zimmet-state-service';
import { Department, DepartmentModel } from '../../../services/department';
import { ExternalInstitution, ExternalInstitutionModel } from '../../../services/external-institution';
import { SecurityDegreeLabels, SecurityDegreeIcons, SecurityDegreeBadgeClass, SecurityDegreeInitials } from '../../../models/securitydegree.model';
import { UrgencyDegreeEnum, UrgencyDegreeLabels, UrgencyDegreeInitials, UrgencyDegreeBadgeClass } from '../../../models/urgencydegree.model';
import { DocumentTypeLabels } from '../../../models/documenttype.model';
import { Common } from '../../../services/common';
import { RoleService } from '../../../services/role-service';

// Kimlik eşlemeleri harf duyarsız (Guid) ve sayı / metin farkı gözetmez (birim)
const key = (id: string | number) => idKey(id)!;

const PAGE_SIZE = 10;
// Sayfalamada aynı anda gösterilen sayfa numarası düğmesi
const PAGE_WINDOW = 5;
// Konu / Nereye hücrelerinde gösterilen en fazla karakter
const CELL_TEXT_LIMIT = 40;

type SortKey = 'created' | 'no' | 'subject' | 'from' | 'to' | 'documentDate' | 'urgency' | 'security';
type SortDir = 'asc' | 'desc';
type DatePresetKey = 'today' | 'week' | 'month' | 'year';

// İvedilik önceliği Gelen Evraklar listesiyle aynı: Yıldırım, Günlüdür, Çok Acele, Acele,
// İvedi Süreli, Normal
const URGENCY_RANK: Record<number, number> = {
  [UrgencyDegreeEnum.Lightning]: 0,
  [UrgencyDegreeEnum.Dated]: 1,
  [UrgencyDegreeEnum.VeryUrgent]: 2,
  [UrgencyDegreeEnum.Urgent]: 3,
  [UrgencyDegreeEnum.UrgentTimeLimited]: 4,
  [UrgencyDegreeEnum.Normal]: 5
};
const ATTENTION_URGENCIES: ReadonlySet<number> = new Set([
  UrgencyDegreeEnum.Lightning, UrgencyDegreeEnum.Dated, UrgencyDegreeEnum.VeryUrgent, UrgencyDegreeEnum.Urgent
]);

const DATE_PRESETS: readonly { key: DatePresetKey; label: string }[] = [
  { key: 'today', label: 'Bugün' },
  { key: 'week', label: 'Son 7 gün' },
  { key: 'month', label: 'Son 30 gün' },
  { key: 'year', label: 'Bu yıl' }
];

// <input type="date"> değeri: yerel saatle yyyy-MM-dd
function toDateInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

type OutgoingRow = OutgoingDocumentModel & {
  departmentName: string;
  departmentTitle: string;
  externalInstitutionName: string;
  recipientTitle: string;
};

/** Giden Evraklar: görünüm Gelen Evraklar (documentlist) listesiyle ortak — üst kart, listeye
 *  yapışık arama/süzgeç şeridi, sade tablo (dl-), sayfalama; ikincil işlemler satır menüsünde. */
@Component({
  imports: [
    GenericModel,
    CommonModule,
    FormsModule
  ],
  templateUrl: './outgoing.html',
  // settings/support/zimmetlerim.css: üst kart (sp-hero, zl-hero); scanlist-queue.css: araç çubuğu,
  // süzgeç alanları (sq-); documentlist.css: tablo, kriterler paneli, sayfalama, menü (dl-).
  styleUrls: [
    '../../settings/settings.css',
    '../../support/support.css',
    '../../zimmetlerim/zimmetlerim.css',
    '../../scanlist/scanlist-queue.css',
    '../../documentlist/documentlist.css',
    './outgoing.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class Outgoing {
  readonly scanListData = signal<OutgoingDocumentModel[]>([]);
  readonly documentsResourceSig = signal<any>(null);
  readonly #toast = inject(FlexiToastService);
  private readonly router = inject(Router);
  // "Zimmet" aksiyonu /gidenevrak/outgoingzimmet üzerinden OutgoingDocumentAllocations'a gidiyor.
  private readonly outgoingDocumentService = inject(OutgoingDocumentService);
  private readonly allocationService = inject(OutgoingDocumentAllocation);
  private readonly zimmetState = inject(ZimmetStateService);
  private readonly departmentService = inject(Department);
  private readonly externalInstitutionService = inject(ExternalInstitution);
  private readonly common = inject(Common);
  private readonly roleService = inject(RoleService);
  readonly loading = computed(() => this.documentsResourceSig()?.isLoading?.() ?? false);

  readonly departments = signal<DepartmentModel[]>([]);
  readonly externalInstitutions = signal<ExternalInstitutionModel[]>([]);

  // Liste görünümünde "Nereden"/"Nereye" sütunları için id -> ad eşlemesi.
  // Anahtarlar küçük harfle tutulur: evrak/dağıtım kayıtlarındaki Guid'ler
  // birim listesindekinden farklı harfle gelebilir (bkz. key()).
  readonly departmentNameMap = computed(() => {
    const map: Record<string, string> = {};
    for (const d of this.departments()) map[key(d.id)] = d.name;
    return map;
  });

  // "Nereden" ve "Nereye" sütunlarında merkez birimler kısa adla gösterilir (yer
  // kazanmak için); kısa adı olmayan birimlerde tam ada düşülür.
  readonly departmentShortNameMap = computed(() => {
    const map: Record<string, string> = {};
    for (const d of this.departments()) map[key(d.id)] = d.shortName?.trim() || d.name;
    return map;
  });

  // Grid sütun filtreleri "Nereden"/"Nereye"/"Türü"/"Giz. Der."/"İvedilik" için
  // ham (id/enum) değer yerine ekranda gösterilen metin üzerinden filtrelenebilsin
  // diye satırlara bu türetilmiş alanlar ekleniyor; görünüm (ikon/rozet) hâlâ
  // hücre şablonlarındaki ham alanlardan (type, securityDegree, ...) hesaplanıyor.
  readonly rows = computed((): OutgoingRow[] => {
    const deptMap = this.departmentNameMap();
    const deptShortMap = this.departmentShortNameMap();
    return this.scanListData().map(doc => {
      // Hücrede kısa biçim (iç birimler kısa adla) virgülle ayrılmış tek
      // satırda; üzerine gelince tam adlar alt alta gösterilir.
      const recipientNames = this.recipientNames(doc, deptShortMap);
      const recipientFullNames = this.recipientNames(doc, deptMap);
      return {
        ...doc,
        departmentName: (doc.departmentId && deptShortMap[key(doc.departmentId)]) || '',
        departmentTitle: (doc.departmentId && deptMap[key(doc.departmentId)]) || '',
        externalInstitutionName: recipientNames.join(', '),
        recipientTitle: recipientFullNames.join('\n')
      };
    });
  });

  // "Nereye" sütunu: evrak birden fazla iç birime ve/veya dış kuruma gidebilir.
  // GetAll yanıtındaki dağıtım listesi (silinmemiş satırlar) okunur; dağıtımı
  // olmayan eski kayıtlarda evrak üzerindeki tek alıcı alanına düşülür.
  // İç birimler verilen eşlemedeki adla (hücrede kısa, title'da tam) yazılır;
  // dış kurumlar her iki durumda da tam adla gösterilir.
  private recipientNames(
    doc: OutgoingDocumentModel,
    deptMap: Record<string, string>
  ): string[] {
    const names = (doc.distributions ?? [])
      .map(d => {
        if (d.departmentId) {
          const name = deptMap[key(d.departmentId)] || d.departmentName || '';
          return name;
        }
        // Dağıtım satırında kurum adı cevapta gelir
        return distributionRecipientName(d);
      })
      .filter(n => n && n !== '-');
    if (names.length) return names;
    // Eski kayıt: evrak üzerindeki tek alıcı; adı cevapta gelir
    const legacy = doc.externalInstitutonId && doc.externalInstitutionName;
    return legacy ? [legacy] : [];
  }

  // Kriterler panelindeki seçenekler
  readonly typeOptions = Object.entries(DocumentTypeLabels).map(([value, label]) => ({ value: Number(value), label }));
  readonly urgencyOptions = Object.entries(UrgencyDegreeLabels).map(([value, label]) => ({ value: Number(value), label }));
  readonly securityOptions = Object.entries(SecurityDegreeLabels).map(([value, label]) => ({ value: Number(value), label }));
  // Nereden: listedeki evrakların birimleri (kısa adla, hücredeki gibi)
  readonly departmentOptions = computed(() => {
    const seen = new Map<string, string>();
    for (const r of this.rows()) {
      if (r.departmentId && r.departmentName) seen.set(key(r.departmentId), r.departmentName);
    }
    return [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, 'tr'));
  });

  readonly documentTypeLabelMap: Record<number, string> = DocumentTypeLabels;

  readonly securityDegreeMap: Record<number, string> = SecurityDegreeLabels;
  readonly securityDegreeIconMap: Record<number, string> = SecurityDegreeIcons;
  readonly securityDegreeBadgeClassMap: Record<number, string> = SecurityDegreeBadgeClass;
  readonly securityDegreeInitialMap: Record<number, string> = SecurityDegreeInitials;

  readonly urgencyDegreeMap: Record<number, string> = UrgencyDegreeLabels;
  readonly urgencyDegreeInitialMap: Record<number, string> = UrgencyDegreeInitials;
  readonly urgencyDegreeBadgeClassMap: Record<number, string> = UrgencyDegreeBadgeClass;

  readonly isBirimEvrakSorumlusu = computed(() => this.roleService.hasBirimEvrakRole());
  readonly loadFailed = computed(() => !!this.documentsResourceSig()?.error?.());

  // Konu / Nereye hücrelerinde CELL_TEXT_LIMIT karakterden sonrası "…"; tamamı title'da
  clip(text: string | null | undefined): string {
    const value = (text ?? '').trim();
    return value.length > CELL_TEXT_LIMIT ? value.slice(0, CELL_TEXT_LIMIT).trimEnd() + '…' : value;
  }

  // ---- Süzgeçler ----
  readonly search = signal('');
  readonly typeFilter = signal<number | null>(null);
  readonly urgencyFilter = signal<number | null>(null);
  readonly securityFilter = signal<number | null>(null);
  readonly departmentFilter = signal<string | null>(null);
  // Nereye: alıcı adlarında geçen metin (büyük/küçük harf duyarsız)
  readonly toFilter = signal('');
  readonly dateFrom = signal('');
  readonly dateTo = signal('');
  readonly page = signal(1);
  readonly filtersOpen = signal(false);
  readonly datePresets = DATE_PRESETS;

  readonly filteredRows = computed(() => {
    const terms = this.search().trim().toLocaleLowerCase('tr').split(/\s+/).filter(Boolean);
    const type = this.typeFilter();
    const urgency = this.urgencyFilter();
    const security = this.securityFilter();
    const department = this.departmentFilter();
    const toTerm = this.toFilter().trim().toLocaleLowerCase('tr');
    const from = this.dateFrom() ? new Date(this.dateFrom() + 'T00:00:00').getTime() : null;
    const to = this.dateTo() ? new Date(this.dateTo() + 'T23:59:59').getTime() : null;

    const rows = this.rows().filter(d => {
      if (type != null && d.type !== type) return false;
      if (urgency != null && d.urgencyDegree !== urgency) return false;
      if (security != null && d.securityDegree !== security) return false;
      if (department && (!d.departmentId || key(d.departmentId) !== department)) return false;
      if (toTerm && !(d.externalInstitutionName + ' ' + d.recipientTitle).toLocaleLowerCase('tr').includes(toTerm)) return false;
      if (from != null || to != null) {
        const t = d.documentDate ? new Date(d.documentDate).getTime() : NaN;
        if (isNaN(t)) return false;
        if (from != null && t < from) return false;
        if (to != null && t > to) return false;
      }
      if (terms.length) {
        // Her kelime evrakın herhangi bir alanında geçmeli
        const haystack = [
          d.qrCode, d.subject, d.departmentName, d.departmentTitle, d.externalInstitutionName, d.recipientTitle
        ].filter(Boolean).join(' ').toLocaleLowerCase('tr');
        if (!terms.every(t => haystack.includes(t))) return false;
      }
      return true;
    });
    return this.sortRows(rows, this.sortKey(), this.sortDir());
  });

  // Kriterler panelindeki grup başlıklarında görünen seçim sayıları
  readonly groupCounts = computed(() => ({
    document: (this.typeFilter() != null ? 1 : 0) + (this.urgencyFilter() != null ? 1 : 0)
      + (this.securityFilter() != null ? 1 : 0),
    routing: (this.departmentFilter() ? 1 : 0) + (this.toFilter().trim() ? 1 : 0),
    date: this.dateFrom() || this.dateTo() ? 1 : 0
  }));
  readonly selectFilterCount = computed(() => {
    const c = this.groupCounts();
    return c.document + c.routing + c.date;
  });
  readonly hasActiveFilters = computed(() => !!this.search().trim() || this.selectFilterCount() > 0);

  private presetRange(k: DatePresetKey): { from: string; to: string } {
    const today = new Date();
    const start = new Date(today);
    switch (k) {
      case 'today': break;
      case 'week': start.setDate(today.getDate() - 6); break;
      case 'month': start.setDate(today.getDate() - 29); break;
      case 'year': start.setMonth(0, 1); break;
    }
    return { from: toDateInput(start), to: toDateInput(today) };
  }

  // Seçili tarih aralığı hazır aralıklardan biriyle birebir aynıysa o düğme seçili görünür
  readonly activeDatePreset = computed<DatePresetKey | null>(() => {
    const from = this.dateFrom(), to = this.dateTo();
    if (!from || !to) return null;
    return DATE_PRESETS.find(p => {
      const r = this.presetRange(p.key);
      return r.from === from && r.to === to;
    })?.key ?? null;
  });

  // Seçili hazır aralığa tekrar tıklanınca tarih süzgeci kaldırılır
  setDatePreset(k: DatePresetKey): void {
    if (this.activeDatePreset() === k) {
      this.dateFrom.set('');
      this.dateTo.set('');
    } else {
      const r = this.presetRange(k);
      this.dateFrom.set(r.from);
      this.dateTo.set(r.to);
    }
    this.page.set(1);
  }

  // Süzgeç değişince ilk sayfaya dönülür
  setFilter<T>(target: { set(v: T): void }, value: T): void {
    target.set(value);
    this.page.set(1);
  }

  // Paneldeki "Kriterleri temizle": arama korunur
  clearCriteria(): void {
    this.typeFilter.set(null);
    this.urgencyFilter.set(null);
    this.securityFilter.set(null);
    this.departmentFilter.set(null);
    this.toFilter.set('');
    this.dateFrom.set('');
    this.dateTo.set('');
    this.page.set(1);
  }

  clearFilters(): void {
    this.search.set('');
    this.clearCriteria();
  }

  // ---- Sayfalama ----
  readonly pageCount = computed(() => Math.max(1, Math.ceil(this.filteredRows().length / PAGE_SIZE)));
  readonly currentPage = computed(() => Math.min(this.page(), this.pageCount()));
  readonly pagedRows = computed(() => {
    const start = (this.currentPage() - 1) * PAGE_SIZE;
    return this.filteredRows().slice(start, start + PAGE_SIZE);
  });
  readonly rangeStart = computed(() => this.filteredRows().length ? (this.currentPage() - 1) * PAGE_SIZE + 1 : 0);
  readonly rangeEnd = computed(() => Math.min(this.currentPage() * PAGE_SIZE, this.filteredRows().length));

  // Geçerli sayfa ortada olacak şekilde en fazla PAGE_WINDOW sayfa numarası
  readonly pageNumbers = computed(() => {
    const total = this.pageCount();
    const current = this.currentPage();
    const start = Math.max(1, Math.min(current - Math.floor(PAGE_WINDOW / 2), total - PAGE_WINDOW + 1));
    const end = Math.min(total, start + PAGE_WINDOW - 1);
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  });

  goToPage(p: number): void {
    this.page.set(Math.min(Math.max(1, p), this.pageCount()));
  }

  readonly emptyText = computed(() => {
    if (this.hasActiveFilters()) return { title: 'Kriterlere uyan evrak yok', desc: 'Arama metnini ya da kriterleri değiştirip yeniden deneyin.' };
    return { title: 'Giden evrak yok', desc: 'Kaydedilen giden evraklar burada görünür.' };
  });

  // ---- Sıralama ----
  // Sütun başlığına tıklanınca o sütuna göre, tekrar tıklanınca ters yönde. Varsayılan: kayıt
  // tarihine göre en yeni üstte. Boş değerli evraklar yön ne olursa olsun en sona kalır.
  readonly sortKey = signal<SortKey>('created');
  readonly sortDir = signal<SortDir>('desc');

  private sortRows(rows: OutgoingRow[], k: SortKey, dir: SortDir): OutgoingRow[] {
    const created = (d: OutgoingRow) => new Date(d.createdDate ?? d.documentDate ?? 0).getTime() || 0;
    const text = (a: string, b: string) => a.localeCompare(b, 'tr', { numeric: true, sensitivity: 'base' });
    const sign = dir === 'asc' ? 1 : -1;
    const urgencyRank = (d: OutgoingRow) => d.urgencyDegree != null ? (URGENCY_RANK[d.urgencyDegree] ?? 6) : 6;

    const spec: Record<SortKey, { empty: (d: OutgoingRow) => boolean; cmp: (a: OutgoingRow, b: OutgoingRow) => number }> = {
      created: { empty: d => !d.createdDate, cmp: (a, b) => created(a) - created(b) },
      no: { empty: d => !d.qrCode, cmp: (a, b) => text(a.qrCode ?? '', b.qrCode ?? '') },
      subject: { empty: d => !d.subject, cmp: (a, b) => text(a.subject ?? '', b.subject ?? '') },
      from: { empty: d => !d.departmentName, cmp: (a, b) => text(a.departmentName, b.departmentName) },
      to: { empty: d => !d.externalInstitutionName, cmp: (a, b) => text(a.externalInstitutionName, b.externalInstitutionName) },
      documentDate: {
        empty: d => !d.documentDate,
        cmp: (a, b) => new Date(a.documentDate!).getTime() - new Date(b.documentDate!).getTime()
      },
      urgency: { empty: d => d.urgencyDegree == null, cmp: (a, b) => urgencyRank(a) - urgencyRank(b) },
      security: { empty: d => d.securityDegree == null, cmp: (a, b) => (b.securityDegree ?? 0) - (a.securityDegree ?? 0) }
    };
    const { empty, cmp } = spec[k];

    return [...rows].sort((a, b) => {
      const ea = empty(a), eb = empty(b);
      if (ea !== eb) return ea ? 1 : -1;
      // Eşitlikte en yeni kayıt üstte
      return (ea ? 0 : sign * cmp(a, b)) || created(b) - created(a);
    });
  }

  // Tarihler ilk tıklamada en yeniden, diğer sütunlar doğal sırada (asc) başlar
  sortByColumn(k: SortKey): void {
    if (this.sortKey() === k) {
      this.sortDir.update(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortKey.set(k);
      this.sortDir.set(k === 'created' || k === 'documentDate' ? 'desc' : 'asc');
    }
    this.page.set(1);
  }

  sortIcon(k: SortKey): string {
    if (this.sortKey() !== k) return 'unfold_more';
    return this.sortDir() === 'asc' ? 'arrow_upward' : 'arrow_downward';
  }

  sortAria(k: SortKey): 'ascending' | 'descending' | 'none' {
    if (this.sortKey() !== k) return 'none';
    return this.sortDir() === 'asc' ? 'ascending' : 'descending';
  }

  isAttention(d: OutgoingDocumentModel): boolean {
    return d.urgencyDegree != null && ATTENTION_URGENCIES.has(d.urgencyDegree);
  }

  // ---- Satır menüsü (Zimmetleme, Güncelle, Sil) ----
  readonly menu = signal<{ id: string; item: OutgoingRow; top: number; left: number } | null>(null);

  toggleMenu(item: OutgoingRow, event: MouseEvent): void {
    event.stopPropagation();
    if (!item.id || this.menu()?.id === item.id) {
      this.menu.set(null);
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const width = 200;
    const height = 140;
    const top = rect.bottom + 4 + height > window.innerHeight ? rect.top - height - 4 : rect.bottom + 4;
    this.menu.set({ id: item.id, item, top, left: Math.max(8, rect.right - width) });
  }

  runMenu(action: 'zimmet' | 'edit' | 'delete'): void {
    const item = this.menu()?.item;
    this.menu.set(null);
    if (!item?.id) return;
    switch (action) {
      case 'zimmet': this.goToZimmet(item.id); break;
      case 'edit': this.goToEdit(item); break;
      case 'delete': this.delete(item.id); break;
    }
  }

  // Menü dışına tıklanınca, kaydırınca ya da Esc ile kapanır
  @HostListener('document:click')
  @HostListener('window:scroll')
  @HostListener('window:resize')
  @HostListener('document:keydown.escape')
  closeMenu(): void {
    if (this.menu()) this.menu.set(null);
  }

  // Excel'de Türkçe karakterlerin doğru açılması için BOM'lu, noktalı virgül ayraçlı CSV
  exportCsv(): void {
    const rows = this.filteredRows();
    if (!rows.length) return;
    const header = ['Belge No', 'Türü', 'Konu', 'Nereden', 'Nereye', 'Belge Tarihi', 'İvedilik', 'Gizlilik', 'Kayıt Tarihi'];
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = rows.map(d => [
      d.qrCode,
      d.type != null ? this.documentTypeLabelMap[d.type] : '',
      d.subject,
      d.departmentTitle || d.departmentName,
      d.recipientTitle.replace(/\n/g, ', '),
      d.documentDate ? new Date(d.documentDate).toLocaleDateString('tr-TR') : '',
      d.urgencyDegree != null ? this.urgencyDegreeMap[d.urgencyDegree] : '',
      d.securityDegree != null ? this.securityDegreeMap[d.securityDegree] : '',
      d.createdDate ? new Date(d.createdDate).toLocaleDateString('tr-TR') : ''
    ].map(cell).join(';'));
    const blob = new Blob(['﻿' + [header.map(cell).join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Giden Evraklar.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  constructor() {
    this.setupDocumentsEffect();
    this.loadDocuments();

    // Liste ekranındaki "Nereden"/"Nereye" sütunları için birim/kurum adları lazım.
    this.loadDepartments();
  }

  private setupDocumentsEffect(): void {
    effect(() => {
      const res = this.documentsResourceSig();
      if (!res || res.isLoading?.()) return;

      // Hata ya da boş liste tablonun boş durumunda gösterilir
      const docs = res.error?.() ? null : res.value?.();
      this.scanListData.set(docs?.length ? this.sortDocuments(docs) : []);
    });
  }

  // Yönetici ve Giden Evrak rolündeki kullanıcılar hiçbir filtre göndermez
  // (tüm kayıtları görür); diğer kullanıcılar kendi departmentId'siyle
  // sınırlanır, böylece aynı birimdeki herkesin oluşturduğu evrakları görür
  // (sadece kendi oluşturduklarını değil).
  private get departmentFilterId(): DepartmentId | undefined {
    return this.roleService.hasAny(['Yönetici', 'Giden Evrak']) ? undefined : this.common.user()?.departmentId ?? undefined;
  }

  // Kayıt tarihine göre en yeni en üstte; kayıt tarihi eşit olan kayıtlarda belge tarihi ile kırılır.
  private sortDocuments(docs: OutgoingDocumentModel[]): OutgoingDocumentModel[] {
    return [...docs].sort((a, b) => {
      const createdDiff = new Date(b.createdDate ?? 0).getTime() - new Date(a.createdDate ?? 0).getTime();
      if (createdDiff !== 0) return createdDiff;
      return new Date(b.documentDate ?? 0).getTime() - new Date(a.documentDate ?? 0).getTime();
    });
  }

  loadDocuments(): void {
    this.documentsResourceSig.set(
      this.outgoingDocumentService.getAll(undefined, this.departmentFilterId)
    );
  }

  // Yalnızca aktif zimmeti "Teslim Edildi" (3) durumundaki evraklar salt okunur
  // Teslim Bilgisi ekranına gider; diğer tüm durumlar (İlk Kayıt, Devir, Teslim Alındı,
  // zimmet yok) Zimmetleme ekranını açar.
  goToZimmet(id: string) {
    this.zimmetState.setOutgoingDocumentId(id);

    this.allocationService.getActiveByDocumentId(id).subscribe({
      next: (allocation) => {
        // status tel üzerinde string gelebildiğinden sayıya çevrilerek karşılaştırılır.
        const delivered = !!allocation?.isActive && Number(allocation.status) === AllocationStatusEnum.Teslim;
        this.router.navigate([delivered ? '/gidenevrak/outgoingteslim' : '/gidenevrak/outgoingzimmet']);
      },
      error: () => this.router.navigate(['/gidenevrak/outgoingzimmet'])
    });
  }

  // ---- Zimmet Geçmişi popup (tüm roller) ----
  // Evrakın mevcut ve geçmiş zimmetleri salt okunur bir popup'ta gösterilir.
  // Birim Evrak Sorumlusu zimmetleme ekranına gidemediği için onun tek erişimi budur.

  readonly zimmetHistoryVisible = signal(false);
  readonly zimmetHistoryLoading = signal(false);
  readonly zimmetHistoryDoc = signal<OutgoingDocumentModel | null>(null);
  readonly zimmetHistory = signal<OutgoingDocumentAllocationModel[]>([]);
  readonly activeZimmet = computed(() => this.zimmetHistory().find(h => h.isActive) ?? null);
  // Hareketler bölümü açılır/kapanır; popup her açılışta açık başlar.
  readonly zimmetHistoryExpanded = signal(true);
  readonly allocationStatusLabels: Record<number, string> = AllocationStatusLabels;

  // Zaman çizelgesindeki nokta ikonu ve renk sınıfı zimmet durumuna göre değişir.
  readonly allocationStatusIcons: Record<number, string> = {
    [AllocationStatusEnum.IlkKayit]: 'post_add',
    [AllocationStatusEnum.Devir]: 'swap_horiz',
    [AllocationStatusEnum.Teslim]: 'handshake',
    [AllocationStatusEnum.Arsiv]: 'inventory_2',
    [AllocationStatusEnum.TeslimAlindi]: 'move_to_inbox',
    [AllocationStatusEnum.KargoyaVerildi]: 'local_shipping'
  };

  readonly allocationStatusClass: Record<number, string> = {
    [AllocationStatusEnum.IlkKayit]: 'is-ilkkayit',
    [AllocationStatusEnum.Devir]: 'is-devir',
    [AllocationStatusEnum.Teslim]: 'is-teslim',
    [AllocationStatusEnum.Arsiv]: 'is-arsiv',
    [AllocationStatusEnum.TeslimAlindi]: 'is-teslimalindi',
    [AllocationStatusEnum.KargoyaVerildi]: 'is-kargo'
  };

  // "Teslim eden" satırı yalnızca evrakın bir başkasından devralındığı kayıtlarda anlamlıdır:
  // İlk Kayıt'ta kimseden devralınmaz, Teslim Alındı'da ise kullanıcı evrakı kendi üzerine
  // aldığı için teslim eden işlemi yapan kişinin kendisidir.
  showsDeliverer(h: OutgoingDocumentAllocationModel): boolean {
    return !!h.createdFullName
      && h.status !== AllocationStatusEnum.IlkKayit
      && h.status !== AllocationStatusEnum.TeslimAlindi;
  }

  initials(fullName?: string | null): string {
    const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const first = parts[0].charAt(0);
    const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return `${first}${last}`.toLocaleUpperCase('tr');
  }

  openZimmetHistory(item: OutgoingDocumentModel): void {
    this.zimmetHistoryDoc.set(item);
    this.zimmetHistory.set([]);
    this.zimmetHistoryExpanded.set(true);
    this.zimmetHistoryVisible.set(true);
    this.zimmetHistoryLoading.set(true);

    this.allocationService.getByDocumentId(item.id).subscribe({
      next: (history) => {
        // Aktif zimmet en üstte, ardından en yeniden eskiye.
        const sorted = (history ?? [])
          .filter(h => !h.isDeleted)
          .sort((a, b) => {
            if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
            return new Date(b.createdDate).getTime() - new Date(a.createdDate).getTime();
          });
        this.zimmetHistory.set(sorted);
        this.zimmetHistoryLoading.set(false);
      },
      error: (err) => {
        console.error('Zimmet geçmişi alınamadı:', err);
        this.zimmetHistoryLoading.set(false);
        this.#toast.showToast('Hata', 'Zimmet geçmişi alınamadı', 'error');
      }
    });
  }

  closeZimmetHistory(): void {
    this.zimmetHistoryVisible.set(false);
  }

  toggleZimmetHistoryExpanded(): void {
    this.zimmetHistoryExpanded.update(v => !v);
  }

  delete(id: string) {
    this.#toast.showSwal(
      'Giden Evrakı Sil?',
      'Giden evrakı silmek istiyor musunuz?',
      'Sil',
      () => {
        this.outgoingDocumentService.deleteOutgoingDocument(id).subscribe(() => {
          this.loadDocuments();
        });
      }
    );
  }

  goToCreate(): void {
    this.router.navigate(['/gidenevrak/outgoing/create']);
  }

  goToEdit(item: OutgoingDocumentModel): void {
    this.router.navigate(['/gidenevrak/outgoing/create', item.id]);
  }

  private loadDepartments(): void {
    this.departmentService.getDepartments().subscribe({
      next: (res) => this.departments.set(res),
      error: (err) => {
        console.error(err);
        this.#toast.showToast('Hata', 'Birimler yüklenemedi', 'error');
      }
    });
  }

}
