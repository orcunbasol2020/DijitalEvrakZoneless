import { idKey } from '../../models/ids';
import { IncomingAttachmentsView } from '../../../components/incoming-attachments-view/incoming-attachments-view';
import {
  ChangeDetectionStrategy,
  Component,
  signal,
  ViewEncapsulation,
  DestroyRef,
  computed,
  inject,
  viewChild,
  ElementRef
} from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import { isPdfBlob, pdfObjectUrl } from '../../services/pdf-blob';
import { ActivatedRoute, Router } from '@angular/router';
import GenericModel from '../../../components/generic-model/generic-model';
import { CommonModule } from '@angular/common';
import { FlexiToastService } from 'flexi-toast';
import { FormsModule } from '@angular/forms';
import { httpResource, HttpErrorResponse } from '@angular/common/http';
import { IncomingDocumentService, incomingErrorMessage } from '../../services/incomingdocument';
import { RoleService } from '../../services/role-service';
import { IncomingDocumentModel, incomingRecipientNames, incomingRecipientsOf, summarizeRecipientNames } from '../../models/incoming-document/incoming-document.model';
import { Common } from '../../services/common';
import { SecurityDegreeLabels, SecurityDegreeIcons, SecurityDegreeBadgeClass, SecurityDegreeInitials } from '../../models/securitydegree.model';
import { UrgencyDegreeEnum, UrgencyDegreeLabels, UrgencyDegreeInitials, UrgencyDegreeBadgeClass } from '../../models/urgencydegree.model';
import { DocumentTypeLabels } from '../../models/documenttype.model';
import { actionRequiredBadgeClass, actionRequiredIcon, actionRequiredLabel } from '../../models/actionrequired.model';
import { Department } from '../../services/department';
import { ExternalInstitution } from '../../services/external-institution';
import { UserModel } from '../users/users';
import { DocumentAllocation } from '../../services/documentallocation';
import { DocumentAllocationModel } from '../../models/documentallocation.model';
import { AllocationStatusEnum, AllocationStatusLabels } from '../../models/allocationstatus.model';
import { UploadDocumentModal } from '../../../components/upload-document-modal/upload-document-modal';
import { DocNoCopyButton } from '../../../components/doc-no-copy-button/doc-no-copy-button';
import { DegreeTip, DegreeTipState, degreeTipAt } from '../../../components/degree-tip/degree-tip';
import { isPublished, isPublishFailed, isPublishing, isSentToPublish, publishStatusLabel } from '../../models/publishstatus.model';
import { DocumentNumberUploadError, DocumentUploadFlow } from '../../services/document-upload-flow';
import { DocumentTransaction } from '../../services/documenttransaction';
import {
  buildProcessSteps, processMilestoneKind, ProcessStep, processTypeIcon, processTypeTone,
  sortProcessTransactions
} from '../../models/process-step';

// Evrakın akış durumu (status) metinleri; 6 ve 10 eski kayıtlarda yayın için kullanılmıştı
const DOCUMENT_STATUS_LABELS: Record<number, string> = {
  1: 'Ön Kayıt',
  2: 'Kayıt Tamamlandı',
  3: 'Teslim Edildi',
  4: 'Eşleştirme',
  5: 'OCR',
  6: 'Kayıt Tamamlandı',
  10: 'Kayıt Tamamlandı'
};

const OCR_STATUS_LABELS: Record<number, string> = {
  0: 'Bekliyor',
  1: 'Tamamlandı',
  2: 'Hatalı'
};

const STATUS_DELIVERED = 3;
const STATUS_PRE_RECORD = 1;

// Yönetici listesi gelen evrakları gösterir; Ön Kayıt (status 1) evraklar Ön Kayıtlar sayfasında
// listelendiği için burada gösterilmez. Yayına gönderilmemiş evrak Evrak Kayıt aşamasındadır
// (kaydı sürüyor / tamamlandı, henüz yayına gönderilmedi).
// Yayına gönderilmiş olanlar yayın durumuna göre ayrılır (Yayınlandı / Aktarımda / Aktarım Hatalı).
type PublishView = 'all' | 'record' | 'done' | 'progress' | 'failed';

/** Numara karşılaştırması için yalnızca harf ve rakam ("2026/123 456" → "2026123456") */
function compactNo(value?: string | null): string {
  return (value ?? '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]/gu, '');
}

function isPreRecord(d: IncomingDocumentModel): boolean {
  return !isSentToPublish(d) && d.status === STATUS_PRE_RECORD;
}

function isInRecord(d: IncomingDocumentModel): boolean {
  return !isSentToPublish(d) && d.status !== STATUS_PRE_RECORD;
}
type DeliveryView = 'all' | 'delivered' | 'undelivered';
type ReleaseView = 'published' | 'unpublished' | 'all';
const DEFAULT_RELEASE_VIEW: ReleaseView = 'published';
type DateField = 'created' | 'document';
type SortKey = 'created' | 'no' | 'from' | 'to' | 'documentDate' | 'urgency' | 'security' | 'delivery';
type SortDir = 'asc' | 'desc';

// İvedilik önceliği: dikkat sırası Yıldırım, Günlüdür, Çok Acele, Acele; ardından
// İvedi Süreli ve Normal (Gelen Evraklar kuyruk görünümüyle aynı).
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

// Kriterler panelindeki hazır belge tarihi aralıkları (bugün dahil)
type DatePresetKey = 'today' | 'week' | 'month' | 'year';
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

// Sayfa başına evrak: kullanıcı seçer, tarayıcıda hatırlanır
const PAGE_SIZES = [10, 20, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 20;
const PAGE_SIZE_STORAGE_KEY = 'documentlist.pageSize';
// Sayfalamada aynı anda gösterilen sayfa numarası düğmesi
const PAGE_WINDOW = 5;

type DocumentRow = IncomingDocumentModel & { currentAssignmentUser?: string | null };

/** Gelen Evraklar (yönetici): tüm gelen evrakların salt izleme listesi. İşleme Al / kilit yok;
 *  Görüntüle evrakın PDF'ini pencerede gösterir; Evrak Kayıt ekranı oradan ve Evrak Bilgileri'nden açılır. Görünüm Gelen Evraklar kuyruk
 *  ekranıyla (scanlist) ortak sq- stillerini kullanır. */
@Component({
  imports: [
    IncomingAttachmentsView,
    GenericModel,
    FormsModule,
    CommonModule,
    UploadDocumentModal,
    DocNoCopyButton,
    DegreeTip
  ],
  templateUrl: './documentlist.html',
  // scanlist.css: Süreç ve Zimmet Geçmişi popup'ları (zh-, sp-); incoming-info-modal.css: Evrak Bilgileri (ei-);
  // scanlist-queue.css: kuyruk kartları, araç çubuğu, satır ve sayfalama (sq-).
  // settings/support/zimmetlerim.css: üst kart (sp-hero, zl-hero, st-chip), Birim Gelen Evrakları ile ortak.
  styleUrls: [
    '../settings/settings.css',
    '../support/support.css',
    '../zimmetlerim/zimmetlerim.css',
    '../scanlist/scanlist.css',
    '../../../components/incoming-info-modal/incoming-info-modal.css',
    '../scanlist/scanlist-queue.css',
    './documentlist.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(window:scroll)': 'hideDegreeTip()',
    '(document:keydown.escape)': 'hideDegreeTip()'
  }
})
export default class Documentlist {
  readonly #common = inject(Common);
  readonly #toast = inject(FlexiToastService);
  private readonly router = inject(Router);
  private readonly incomingDocumentService = inject(IncomingDocumentService);
  private readonly allocationService = inject(DocumentAllocation);
  private readonly transactionService = inject(DocumentTransaction);
  private readonly departmentService = inject(Department);
  private readonly externalInstitutionService = inject(ExternalInstitution);

  readonly user = computed(() => this.#common.user());
  readonly documents = signal<DocumentRow[]>([]);
  readonly loading = signal(false);
  readonly loadFailed = signal(false);

  readonly securityDegreeMap: Record<number, string> = SecurityDegreeLabels;
  readonly securityDegreeIconMap: Record<number, string> = SecurityDegreeIcons;
  /** Tablodaki gizlilik rozetinde baş harf (T, Ö, H, K, G, Ç, K) */
  readonly securityDegreeInitialMap: Record<number, string> = SecurityDegreeInitials;
  readonly securityDegreeBadgeClassMap: Record<number, string> = SecurityDegreeBadgeClass;
  readonly urgencyDegreeMap: Record<number, string> = UrgencyDegreeLabels;
  readonly urgencyDegreeInitialMap: Record<number, string> = UrgencyDegreeInitials;
  readonly urgencyDegreeBadgeClassMap: Record<number, string> = UrgencyDegreeBadgeClass;
  readonly documentTypeLabels: Record<number, string> = DocumentTypeLabels;
  readonly statusLabels = DOCUMENT_STATUS_LABELS;

  // Süzgeç seçenekleri: ivedilik dikkat sırasıyla, gizlilik yüksekten düşüğe
  readonly urgencyOptions = Object.entries(UrgencyDegreeLabels)
    .map(([value, label]) => ({ value: Number(value), label }))
    .sort((a, b) => (URGENCY_RANK[a.value] ?? 9) - (URGENCY_RANK[b.value] ?? 9));
  readonly securityOptions = Object.entries(SecurityDegreeLabels)
    .map(([value, label]) => ({ value: Number(value), label }))
    .sort((a, b) => b.value - a.value);
  readonly typeOptions = Object.entries(DocumentTypeLabels)
    .map(([value, label]) => ({ value: Number(value), label }));

  // ---- Nereden / Nereye adları ----
  // Bakanlık birimi satırda kısa adıyla (yoksa tam adıyla), dış kurum tam adıyla yazılır
  private readonly departmentNames = signal<Record<string, { name: string; short: string }>>({});
  // Üst birim -> doğrudan alt birimler (Birimim süzgecinde alt birimleri de kapsamak için)
  private readonly departmentChildren = signal<Record<string, string[]>>({});

  readonly departmentOptions = computed(() =>
    Object.entries(this.departmentNames())
      .map(([id, d]) => ({ id, label: d.short && d.short !== d.name ? `${d.short} · ${d.name}` : d.name }))
      .sort((a, b) => a.label.localeCompare(b.label, 'tr')));

  // Kurum adı cevapta gelir (externalInstitutionName); ~160.000 kurumluk liste ad için çekilmez
  fromName(d: IncomingDocumentModel): string {
    return d.externalInstitutionName || '';
  }

  // Nereye: evrak birden fazla birime gidebilir (distributions); adlar birim listesinden çözülür.
  // Kısa biçimde kısa ad + "(B)", tam biçimde (tooltip, CSV, arama) tam ad + "(Bilgi)"
  private toNames(d: IncomingDocumentModel, compact: boolean): string[] {
    const names = this.departmentNames();
    return incomingRecipientNames(d, id => {
      const dept = names[idKey(id)!];
      return dept && (compact ? (dept.short || dept.name) : dept.name);
    }, compact ? 'B' : 'Bilgi');
  }

  // Tüm alıcılar virgülle (sıralama, arama, CSV ve önizleme için)
  toName(d: IncomingDocumentModel, compact = true): string {
    return this.toNames(d, compact).join(', ');
  }

  // Satır hücresi tam adlarla: çok alıcıda "X ve N birim daha"; tam liste title'da alt alta
  toCell(d: IncomingDocumentModel): string {
    return summarizeRecipientNames(this.toNames(d, false));
  }

  toTitle(d: IncomingDocumentModel): string {
    return this.toNames(d, false).join('\n');
  }


  // ---- Süzgeçler ----
  readonly search = signal('');
  readonly urgencyFilter = signal<number | null>(null);
  readonly securityFilter = signal<number | null>(null);
  readonly typeFilter = signal<number | null>(null);
  readonly departmentFilter = signal<string | null>(null);
  // Nereden: kurum adında geçen metin (büyük/küçük harf duyarsız)
  readonly fromFilter = signal('');
  // Nereden önerileri: listedeki evrakların kurumları (kurum listesi ~160.000 kayıt, ayrıca çekilmez)
  readonly fromOptions = computed(() => {
    const names = new Set<string>();
    for (const d of this.documents()) {
      const n = this.fromName(d).trim();
      if (n) names.add(n);
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'tr'));
  });
  // "Birimim": yalnızca kullanıcının birimine ya da ona bağlı alt birimlere (alıcılarından
  // biri olarak) gelen evraklar
  readonly ownDepartmentOnly = signal(false);
  readonly ownDepartmentId = computed(() => idKey(this.user()?.departmentId) ?? null);
  // Kullanıcının birimi ve tüm alt birimleri (her derinlikte); döngüye karşı ziyaret edilenler atlanır
  readonly ownDepartmentScope = computed(() => {
    const scope = new Set<string>();
    const root = this.ownDepartmentId();
    if (!root) return scope;
    const children = this.departmentChildren();
    const queue = [root];
    while (queue.length) {
      const id = queue.pop()!;
      if (scope.has(id)) continue;
      scope.add(id);
      queue.push(...(children[id] ?? []));
    }
    return scope;
  });
  readonly subDepartmentCount = computed(() => Math.max(0, this.ownDepartmentScope().size - 1));
  readonly ownDepartmentName = computed(() => {
    const id = this.ownDepartmentId();
    const d = id ? this.departmentNames()[id] : undefined;
    return d ? (d.short || d.name) : '';
  });
  readonly deliveryFilter = signal<DeliveryView>('all');
  /** Yayın ayrımı: açılışta yalnızca Atlas'ta yayınlanan evrak; Yayınlanmayan kayıt, kuyruk ve hatalıları kapsar */
  readonly releaseView = signal<ReleaseView>(DEFAULT_RELEASE_VIEW);
  readonly dateFrom = signal('');
  readonly dateTo = signal('');
  // Tarih aralığının uygulandığı alan: kayıt tarihi (createdDate) ya da belge tarihi (documentDate).
  // Ön kayıtta belge tarihi girilmediği için varsayılan kayıt tarihidir.
  readonly dateField = signal<DateField>('created');
  readonly dateFieldOptions: readonly { value: DateField; label: string }[] = [
    { value: 'created', label: 'Kayıt Tarihi' },
    { value: 'document', label: 'Belge Tarihi' }
  ];
  readonly publishFilter = signal<PublishView>('all');
  /** Listenin üstündeki Durum süzgeci; gizliyken publishFilter hep 'all' kalır */
  readonly statusFilterVisible = false;
  readonly page = signal(1);
  readonly pageSizes = PAGE_SIZES;
  readonly pageSize = signal<number>(this.#readStoredPageSize());
  readonly filtersOpen = signal(false);

  #readStoredPageSize(): number {
    let v = NaN;
    try { v = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY)); } catch { /* depolama kapalı olabilir */ }
    return (PAGE_SIZES as readonly number[]).includes(v) ? v : DEFAULT_PAGE_SIZE;
  }

  setPageSize(size: number): void {
    this.pageSize.set(size);
    this.page.set(1);
    try { localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size)); } catch { /* depolama kapalı olabilir */ }
  }

  // Aktarımı hatalı evrak sayısı: üst kartta uyarı çipi olarak gösterilir
  readonly failedCount = computed(() => this.documents().filter(d => isPublishFailed(d)).length);

  /**
   * Arama: her kelime evrakın herhangi bir alanında geçmeli (ör. "ankara 2026"). Belge no ve orijinal no'da ayrıca
   * "/", boşluk ve tire yok sayılır ("2026123456" → 2026/123456). Arama yoksa null.
   */
  readonly #searchMatcher = computed(() => {
    const query = this.search().trim().toLocaleLowerCase('tr');
    if (!query) return null;
    const terms = query.split(/\s+/).filter(Boolean);
    const compactQuery = compactNo(query);
    return (d: IncomingDocumentModel) => {
      if (compactQuery && (compactNo(d.qrCode).includes(compactQuery) || compactNo(d.orginalNo).includes(compactQuery))) {
        return true;
      }
      const haystack = [
        d.qrCode, d.orginalNo, d.subject, d.currentAssignmentUser,
        this.fromName(d), this.toName(d, false), this.toName(d)
      ].filter(Boolean).join(' ').toLocaleLowerCase('tr');
      return terms.every(t => haystack.includes(t));
    };
  });

  /** Süzgeçlerle sonuç yokken yalnızca aramaya uyan evrak sayısı (boş listede "Süzgeçler olmadan ara" için) */
  readonly searchOnlyCount = computed(() => {
    const match = this.#searchMatcher();
    return match ? this.documents().filter(match).length : 0;
  });

  /**
   * Yayın ve Teslim ayrımları dışındaki tüm süzgeçlerden geçen evraklar. Liste bundan, ayrım düğmelerindeki
   * sayılar da bundan hesaplanır: her düğmenin sayısı diğer süzgeçler uygulanmışken o seçeneğe düşen evraktır.
   */
  readonly #baseRows = computed(() => {
    const match = this.#searchMatcher();
    const urgency = this.urgencyFilter();
    const security = this.securityFilter();
    const type = this.typeFilter();
    const department = this.departmentFilter();
    const fromTerm = this.fromFilter().trim().toLocaleLowerCase('tr');
    const ownScope = this.ownDepartmentOnly() && this.ownDepartmentId() ? this.ownDepartmentScope() : null;
    const from = this.dateFrom() ? new Date(this.dateFrom() + 'T00:00:00').getTime() : null;
    const to = this.dateTo() ? new Date(this.dateTo() + 'T23:59:59').getTime() : null;
    const publish = this.publishFilter();
    const byCreated = this.dateField() === 'created';

    return this.documents().filter(d => {
      if (urgency != null && d.urgencyDegree !== urgency) return false;
      if (security != null && d.securityDegree !== security) return false;
      if (type != null && d.documentTypeId !== type) return false;
      // Birim süzgeci backend'deki gibi: birim evrakın alıcılarından biri mi
      if (department && !incomingRecipientsOf(d).some(r => idKey(r.departmentId) === department)) return false;
      if (fromTerm && !this.fromName(d).toLocaleLowerCase('tr').includes(fromTerm)) return false;
      if (ownScope && !incomingRecipientsOf(d).some(r => ownScope.has(idKey(r.departmentId)!))) return false;
      if (from != null || to != null) {
        const value = byCreated ? d.createdDate : d.documentDate;
        const t = value ? new Date(value).getTime() : NaN;
        if (isNaN(t)) return false;
        if (from != null && t < from) return false;
        if (to != null && t > to) return false;
      }
      if (publish === 'record' && !isInRecord(d)) return false;
      if (publish === 'done' && !isPublished(d)) return false;
      if (publish === 'progress' && !isPublishing(d)) return false;
      if (publish === 'failed' && !isPublishFailed(d)) return false;
      if (match && !match(d)) return false;
      return true;
    });
  });

  #matchesRelease(d: IncomingDocumentModel, release: ReleaseView): boolean {
    return release === 'all' || (release === 'published' ? isPublished(d) : !isPublished(d));
  }

  #matchesDelivery(d: IncomingDocumentModel, delivery: DeliveryView): boolean {
    return delivery === 'all' || (delivery === 'delivered' ? d.status === STATUS_DELIVERED : d.status !== STATUS_DELIVERED);
  }

  readonly filteredRows = computed(() => {
    const release = this.releaseView();
    const delivery = this.deliveryFilter();
    const rows = this.#baseRows().filter(d => this.#matchesRelease(d, release) && this.#matchesDelivery(d, delivery));
    return this.sortRows(rows, this.sortKey(), this.sortDir());
  });

  // Ayrım düğmelerindeki sayılar: Yayın seçeneklerinde Teslim süzgeci uygulanır, Teslim seçeneklerinde Yayın
  readonly releaseCounts = computed(() => {
    const delivery = this.deliveryFilter();
    const rows = this.#baseRows().filter(d => this.#matchesDelivery(d, delivery));
    const counts: Record<ReleaseView, number> = { published: 0, unpublished: 0, all: rows.length };
    for (const d of rows) counts[isPublished(d) ? 'published' : 'unpublished']++;
    return counts;
  });

  readonly deliveryCounts = computed(() => {
    const release = this.releaseView();
    const rows = this.#baseRows().filter(d => this.#matchesRelease(d, release));
    const counts: Record<DeliveryView, number> = { delivered: 0, undelivered: 0, all: rows.length };
    for (const d of rows) counts[d.status === STATUS_DELIVERED ? 'delivered' : 'undelivered']++;
    return counts;
  });

  // ---- "N hatalı" uyarısı: tıklanınca yalnızca aktarımı hatalı evraklar ----
  showFailedOnly(): void {
    this.releaseView.set('unpublished');
    this.publishFilter.set('failed');
    // Hatalı aktarımlar her tarihten listelenir (Bugün süzgeci kalkar)
    if (this.todayOnly()) { this.dateFrom.set(''); this.dateTo.set(''); }
    this.page.set(1);
  }

  clearPublishFilter(): void {
    this.setFilter(this.publishFilter, 'all');
  }

  // "Aktarılmadı" durumundan Dijitalleştirme Takip'in Aktarılamayanlar grubuna: hata detayı ve Yeniden Dene orada
  openTransferError(item: DocumentRow, event: Event): void {
    event.stopPropagation();
    this.router.navigate(['/dijitallestirme-takip'], { queryParams: { group: 'error', q: item.qrCode || null } });
  }

  readonly selectFilterCount = computed(() =>
    (this.urgencyFilter() != null ? 1 : 0) + (this.securityFilter() != null ? 1 : 0)
    + (this.typeFilter() != null ? 1 : 0) + (this.departmentFilter() ? 1 : 0)
    + (this.fromFilter().trim() ? 1 : 0) + (this.deliveryFilter() !== 'all' ? 1 : 0)
    + (this.dateFrom() || this.dateTo() ? 1 : 0));

  // Kriterler panelinde grup başlıklarındaki seçim sayıları
  readonly groupCounts = computed(() => ({
    document: (this.typeFilter() != null ? 1 : 0) + (this.urgencyFilter() != null ? 1 : 0)
      + (this.securityFilter() != null ? 1 : 0),
    routing: (this.fromFilter().trim() ? 1 : 0) + (this.departmentFilter() ? 1 : 0) + (this.deliveryFilter() !== 'all' ? 1 : 0),
    date: this.dateFrom() || this.dateTo() ? 1 : 0
  }));

  readonly releaseOptions: readonly { value: ReleaseView; label: string; hint: string }[] = [
    { value: 'published', label: 'Yayınlanan', hint: "Atlas'ta yayınlanmış evraklar" },
    { value: 'unpublished', label: 'Yayınlanmayan', hint: 'Henüz yayınlanmamış evraklar (kayıtta, yayın kuyruğunda ya da aktarımı hatalı)' },
    { value: 'all', label: 'Tümü', hint: 'Yayınlanmış ve yayınlanmamış tüm evraklar' }
  ];

  readonly deliveryOptions: readonly { value: DeliveryView; label: string; tone?: 'ok' | 'wait'; hint: string }[] = [
    { value: 'all', label: 'Tümü', hint: 'Tüm evrakları göster' },
    { value: 'delivered', label: 'Teslim edildi', tone: 'ok', hint: 'Birime teslim edilen evraklar' },
    { value: 'undelivered', label: 'Teslim edilmedi', tone: 'wait', hint: 'Birime henüz teslim edilmemiş evraklar' }
  ];

  // Teslim süzgeci kriter panelinde seçilir; seçiliyken araç çubuğunda kaldırılabilir etiket olarak görünür
  readonly deliveryChip = computed(() => {
    const value = this.deliveryFilter();
    return value === 'all' ? null : this.deliveryOptions.find(o => o.value === value) ?? null;
  });

  // ---- Hazır belge tarihi aralıkları ----
  readonly datePresets = DATE_PRESETS;

  private presetRange(key: DatePresetKey): { from: string; to: string } {
    const today = new Date();
    const start = new Date(today);
    switch (key) {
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
  setDatePreset(key: DatePresetKey): void {
    if (this.activeDatePreset() === key) {
      this.dateFrom.set('');
      this.dateTo.set('');
    } else {
      const r = this.presetRange(key);
      this.dateFrom.set(r.from);
      this.dateTo.set(r.to);
    }
    this.page.set(1);
  }

  // Araç çubuğundaki "Bugün" düğmesi: kriter panelindeki tarih süzgecinin kayıt tarihi + Bugün aralığı.
  // Açılışta seçili; kaldırılınca tarih süzgeci tamamen kalkar (tüm tarihler)
  readonly todayOnly = computed(() => this.dateField() === 'created' && this.activeDatePreset() === 'today');

  toggleToday(): void {
    if (this.todayOnly()) {
      this.dateFrom.set('');
      this.dateTo.set('');
    } else {
      this.applyToday();
    }
    this.page.set(1);
  }

  private applyToday(): void {
    const today = this.presetRange('today');
    this.dateField.set('created');
    this.dateFrom.set(today.from);
    this.dateTo.set(today.to);
  }

  // Paneldeki "Kriterleri temizle": yalnızca paneldeki alanlar (teslim durumu dahil); arama, yayın durumu
  // ve Birimim (araç çubuğundakiler) korunur
  clearCriteria(): void {
    this.urgencyFilter.set(null);
    this.securityFilter.set(null);
    this.typeFilter.set(null);
    this.departmentFilter.set(null);
    this.fromFilter.set('');
    this.deliveryFilter.set('all');
    this.dateFrom.set('');
    this.dateTo.set('');
    this.page.set(1);
  }

  readonly hasActiveFilters = computed(() =>
    !!this.search().trim() || this.selectFilterCount() > 0 || this.publishFilter() !== 'all'
    || this.deliveryFilter() !== 'all' || this.releaseView() !== DEFAULT_RELEASE_VIEW || this.ownDepartmentOnly());

  readonly pageCount = computed(() => Math.max(1, Math.ceil(this.filteredRows().length / this.pageSize())));
  readonly currentPage = computed(() => Math.min(this.page(), this.pageCount()));
  readonly pagedRows = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize();
    return this.filteredRows().slice(start, start + this.pageSize());
  });
  readonly rangeStart = computed(() => this.filteredRows().length ? (this.currentPage() - 1) * this.pageSize() + 1 : 0);
  readonly rangeEnd = computed(() => Math.min(this.currentPage() * this.pageSize(), this.filteredRows().length));

  // Geçerli sayfa ortada olacak şekilde en fazla PAGE_WINDOW sayfa numarası
  readonly pageNumbers = computed(() => {
    const total = this.pageCount();
    const current = this.currentPage();
    const start = Math.max(1, Math.min(current - Math.floor(PAGE_WINDOW / 2), total - PAGE_WINDOW + 1));
    const end = Math.min(total, start + PAGE_WINDOW - 1);
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  });

  readonly emptyText = computed(() => {
    if (this.todayOnly() && this.selectFilterCount() === 1 && !this.search().trim()) {
      return { title: 'Bugün kaydedilen evrak yok', desc: 'Önceki günlerin evrakları için "Bugün" süzgecini kaldırın.' };
    }
    if (this.hasActiveFilters()) return { title: 'Kriterlere uyan evrak yok', desc: 'Arama metnini ya da kriterleri değiştirip yeniden deneyin.' };
    return { title: 'Gelen evrak yok', desc: 'Kaydedilen gelen evraklar burada görünür.' };
  });

  // Sıralama: sütun başlığına tıklanınca o sütuna göre, aynı başlığa tekrar tıklanınca ters
  // yönde sıralanır. "asc" her sütunun doğal sırasıdır: metinde A→Z, tarihte eskiden yeniye,
  // ivedilik ve gizlilikte en yüksekten başlayarak, durumda iş akışı sırasıyla.
  // Boş değerli evraklar yön ne olursa olsun en sona kalır.
  private sortRows(rows: DocumentRow[], key: SortKey, dir: SortDir): DocumentRow[] {
    const created = (d: DocumentRow) => new Date(d.createdDate ?? d.documentDate ?? 0).getTime() || 0;
    const text = (a: string, b: string) => a.localeCompare(b, 'tr', { numeric: true, sensitivity: 'base' });
    const sign = dir === 'asc' ? 1 : -1;

    // Her anahtar için: değer boş mu ve iki evrakın doğal karşılaştırması
    const spec: Record<SortKey, { empty: (d: DocumentRow) => boolean; cmp: (a: DocumentRow, b: DocumentRow) => number }> = {
      created: { empty: d => !d.createdDate, cmp: (a, b) => created(a) - created(b) },
      no: { empty: d => !d.qrCode, cmp: (a, b) => text(a.qrCode ?? '', b.qrCode ?? '') },
      from: { empty: d => !this.fromName(d), cmp: (a, b) => text(this.fromName(a), this.fromName(b)) },
      to: { empty: d => !this.toName(d, false), cmp: (a, b) => text(this.toName(a, false), this.toName(b, false)) },
      documentDate: {
        empty: d => !d.documentDate,
        cmp: (a, b) => new Date(a.documentDate).getTime() - new Date(b.documentDate).getTime()
      },
      urgency: { empty: d => d.urgencyDegree == null, cmp: (a, b) => this.urgencyRank(a) - this.urgencyRank(b) },
      security: { empty: d => d.securityDegree == null, cmp: (a, b) => (b.securityDegree ?? 0) - (a.securityDegree ?? 0) },
      delivery: { empty: () => false, cmp: (a, b) => this.deliveryRank(a) - this.deliveryRank(b) }
    };
    const { empty, cmp } = spec[key];

    return [...rows].sort((a, b) => {
      const ea = empty(a), eb = empty(b);
      if (ea !== eb) return ea ? 1 : -1;
      // Eşitlikte en yeni kayıt üstte
      return (ea ? 0 : sign * cmp(a, b)) || created(b) - created(a);
    });
  }

  readonly sortKey = signal<SortKey>('created');
  readonly sortDir = signal<SortDir>('desc');

  // Tarihler ilk tıklamada en yeniden, diğer sütunlar doğal sırada (asc) başlar
  sortByColumn(key: SortKey): void {
    if (this.sortKey() === key) {
      this.sortDir.update(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortKey.set(key);
      this.sortDir.set(key === 'created' || key === 'documentDate' ? 'desc' : 'asc');
    }
    this.page.set(1);
  }

  sortIcon(key: SortKey): string {
    if (this.sortKey() !== key) return 'unfold_more';
    return this.sortDir() === 'asc' ? 'arrow_upward' : 'arrow_downward';
  }

  sortAria(key: SortKey): 'ascending' | 'descending' | 'none' {
    if (this.sortKey() !== key) return 'none';
    return this.sortDir() === 'asc' ? 'ascending' : 'descending';
  }

  private urgencyRank(d: IncomingDocumentModel): number {
    return d.urgencyDegree != null ? (URGENCY_RANK[d.urgencyDegree] ?? 6) : 6;
  }

  isAttention(d: IncomingDocumentModel): boolean {
    return d.urgencyDegree != null && ATTENTION_URGENCIES.has(d.urgencyDegree);
  }

  isDelivered(d: IncomingDocumentModel): boolean {
    return d.status === STATUS_DELIVERED;
  }

  // Durum sütunu: evrakın gerçek aşaması. Önceden teslim edilmeyen her evrak "Aktarımda" görünüyordu;
  // yayına hiç gönderilmemiş evrak da öyle yazıyordu. Sıra: teslim > yayın durumu > kayıt aşaması.
  // hint, etiketin üzerine gelince görünen açıklamadır.
  deliveryView(d: IncomingDocumentModel): { label: string; tone: 'ok' | 'info' | 'wait' | 'fail' | 'neutral'; hint: string } {
    if (this.isDelivered(d)) return { label: 'Teslim edildi', tone: 'ok', hint: 'Evrak yayınlandı ve birime teslim edildi' };
    // Yayınlanmış evrak, teslimi ne kadar beklerse beklesin "Yayınlandı" görünür (önemli olan yayın durumu)
    if (isPublished(d)) return { label: 'Yayınlandı', tone: 'info', hint: "Atlas'a aktarıldı; birime teslim bekleniyor" };
    if (isPublishFailed(d)) return { label: 'Aktarılmadı', tone: 'fail', hint: 'Atlas aktarımı hata aldı; tıklayınca Dijitalleştirme Takip\'te hata detayı ve Yeniden Dene' };
    if (isPublishing(d)) return { label: 'Aktarımda', tone: 'wait', hint: "Yayına gönderildi; Atlas'a aktarılmayı bekliyor" };
    return d.status === STATUS_PRE_RECORD
      ? { label: 'Ön Kayıt', tone: 'neutral', hint: 'Ön kaydı yapıldı, evrak kaydı bekliyor' }
      : { label: 'Yayınlanmadı', tone: 'neutral', hint: 'Kaydı yapıldı, henüz yayına gönderilmedi' };
  }

  // Durum sütununun sırası: iş akışındaki yerine göre (ön kayıt → yayınlanmadı → aktarımda →
  // aktarılmadı → yayınlandı → teslim edildi)
  private deliveryRank(d: IncomingDocumentModel): number {
    if (this.isDelivered(d)) return 5;
    if (isPublished(d)) return 4;
    if (isPublishFailed(d)) return 3;
    if (isPublishing(d)) return 2;
    return d.status === STATUS_PRE_RECORD ? 0 : 1;
  }

  // ---- Evrak silme (yalnızca yönetici, yayına gönderilmemiş evrak; Evrak Bilgileri'nin alt satırından) ----
  // Ön kayıt ya da kayıt aşamasındaki, Atlas'a gönderilmemiş evrak onaydan sonra silinir
  // (POST DeleteUnpublished). Teslim edilmiş evrakı ve zimmet / numara gibi ayrıntıları backend
  // denetler; reddederse nedeni Message ile gösterilir.
  readonly #isAdmin = inject(RoleService).hasAny(['Yönetici']);
  readonly deletingId = signal<string | null>(null);

  canDelete(d: IncomingDocumentModel): boolean {
    return this.#isAdmin && !!d.id && !isSentToPublish(d) && !this.isDelivered(d);
  }

  deleteFromInfo(): void {
    const item = this.infoDoc();
    if (item) this.confirmDelete(item);
  }

  // Onay penceresi (Gelen Evraklar'daki Sil onayıyla aynı): evrak kartı ve ne olacağı maddeler halinde.
  // İstek sürerken pencere açık kalır, hata pencerede gösterilir; başarıda pencere kapanır.
  readonly deleteState = signal<{ item: DocumentRow; saving: boolean; error?: string } | null>(null);
  readonly deleteDialog = viewChild<ElementRef<HTMLDialogElement>>('deleteDialog');

  private confirmDelete(item: DocumentRow): void {
    if (!item.id || !this.canDelete(item) || this.deletingId()) return;
    this.deleteState.set({ item, saving: false });
    this.deleteDialog()?.nativeElement.showModal();
  }

  closeDelete(): void {
    if (this.deleteState()?.saving) return;
    const dialog = this.deleteDialog()?.nativeElement;
    if (dialog?.open) dialog.close();
    this.deleteState.set(null);
  }

  /** Esc ile kapanma istek sürerken engellenir */
  onDeleteCancel(event: Event): void {
    if (this.deleteState()?.saving) event.preventDefault();
  }

  /** Arka plana tıklamak kapatır (dialog'un kendisine düşen tıklama) */
  onDeleteBackdrop(event: MouseEvent): void {
    if (event.target === this.deleteDialog()?.nativeElement) this.closeDelete();
  }

  applyDelete(): void {
    const state = this.deleteState();
    const id = state?.item.id;
    if (!state || !id || state.saving) return;
    this.deleteState.set({ item: state.item, saving: true });
    this.deletingId.set(id);
    this.incomingDocumentService.deleteUnpublished(id).subscribe({
      next: res => {
        this.deletingId.set(null);
        this.deleteState.set(null);
        const dialog = this.deleteDialog()?.nativeElement;
        if (dialog?.open) dialog.close();
        if (this.infoDoc()?.id === id) this.closeInfo();
        // Liste yenilenene kadar satır hemen kalkar
        this.documents.update(list => list.filter(d => d.id !== id));
        this.#toast.showToast('Silindi', res?.message || 'Evrak silindi.', 'success');
        this.loadDocuments();
      },
      error: (err: HttpErrorResponse) => {
        this.deletingId.set(null);
        const fallback = err?.status === 404 || err?.status === 405
          ? 'Sunucuda evrak silme özelliği henüz yok.'
          : err?.status === 401 || err?.status === 403
            ? 'Evrak silme yetkiniz yok.'
            : 'Evrak silinemedi.';
        this.deleteState.set({ item: state.item, saving: false, error: incomingErrorMessage(err, fallback) });
      }
    });
  }

  // ---- İvedilik / gizlilik bilgi kartı (ortak DegreeTip bileşeni) ----
  readonly degreeTip = signal<DegreeTipState | null>(null);

  showDegreeTip(event: Event, kind: DegreeTipState['kind'], value: number): void {
    this.degreeTip.set(degreeTipAt(event, kind, value));
  }

  hideDegreeTip(): void {
    if (this.degreeTip()) this.degreeTip.set(null);
  }

  // Süzgeç değişince ilk sayfaya dönülür
  setFilter<T>(target: { set(v: T): void }, value: T): void {
    target.set(value);
    this.page.set(1);
  }

  clearFilters(): void {
    this.search.set('');
    this.urgencyFilter.set(null);
    this.securityFilter.set(null);
    this.typeFilter.set(null);
    this.departmentFilter.set(null);
    this.fromFilter.set('');
    this.ownDepartmentOnly.set(false);
    this.deliveryFilter.set('all');
    this.releaseView.set(DEFAULT_RELEASE_VIEW);
    this.dateFrom.set('');
    this.dateTo.set('');
    this.publishFilter.set('all');
    this.page.set(1);
  }

  /** Arama kalır, diğer süzgeçler (tarih, durum, birim ...) kaldırılır */
  clearFiltersKeepSearch(): void {
    const search = this.search();
    this.clearFilters();
    this.search.set(search);
    // "Süzgeçler olmadan n sonuç" yayınlanmamışları da sayar; hepsi görünsün
    this.releaseView.set('all');
  }

  goToPage(p: number): void {
    this.page.set(Math.min(Math.max(1, p), this.pageCount()));
  }

  constructor() {
    // Sayfa her açılışta Bugün (kayıt tarihi) süzgeciyle gelir
    this.applyToday();
    // Yönetici Paneli'nin "Bugün Gelen" kartından gelindiğinde: bugün kaydedilen tüm evraklar (durum fark etmeksizin)
    if (inject(ActivatedRoute).snapshot.queryParamMap.get('filtre') === 'bugun-gelen') {
      this.releaseView.set('all');
    }
    this.loadDocuments();
    this.loadLookups();
  }

  get currentUserId(): string | undefined {
    return this.user()?.id;
  }

  // Tüm gelen evraklar tek istekte çekilir; süzme istemcide yapılır
  loadDocuments(): void {
    this.loading.set(true);
    this.loadFailed.set(false);
    this.incomingDocumentService.getAllIncomingDocuments().subscribe({
      next: (docs) => {
        this.documents.set((docs ?? []).filter(d => !d.isDeleted && !isPreRecord(d)));
        this.loading.set(false);
      },
      error: (err) => {
        console.error('Gelen evraklar alınamadı:', err);
        this.loading.set(false);
        this.loadFailed.set(true);
      }
    });
  }

  private loadLookups(): void {
    this.departmentService.getDepartments().subscribe({
      next: (list) => {
        const depts = (list ?? []).filter(x => x.id);
        this.departmentNames.set(Object.fromEntries(depts
          .map(x => [idKey(x.id)!, { name: x.name, short: x.shortName?.trim() || '' }])));
        const children: Record<string, string[]> = {};
        for (const x of depts) {
          const parent = idKey(x.parentId);
          const id = idKey(x.id)!;
          if (parent && parent !== id) (children[parent] ??= []).push(id);
        }
        this.departmentChildren.set(children);
      },
      error: (err) => console.error('Birimler alınamadı:', err)
    });
  }

  // Excel'de Türkçe karakterlerin doğru açılması için BOM'lu, noktalı virgül ayraçlı CSV
  exportCsv(): void {
    const rows = this.filteredRows();
    if (!rows.length) return;
    const header = ['Evrak No', 'Türü', 'Konu', 'Nereden', 'Nereye', 'Belge Tarihi', 'Orijinal No',
      'İvedilik', 'Gizlilik', 'Durum', 'Yayın Durumu', 'Teslim', 'Atanan Personel', 'Kayıt Tarihi'];
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = rows.map(d => [
      d.qrCode,
      this.documentTypeLabels[d.documentTypeId] ?? '',
      d.subject,
      this.fromName(d),
      this.toName(d, false),
      d.documentDate ? new Date(d.documentDate).toLocaleDateString('tr-TR') : '',
      d.orginalNo,
      d.urgencyDegree != null ? this.urgencyDegreeMap[d.urgencyDegree] : '',
      this.securityDegreeMap[d.securityDegree] ?? '',
      DOCUMENT_STATUS_LABELS[d.status] ?? '',
      publishStatusLabel(d),
      this.deliveryView(d).label,
      d.currentAssignmentUser ?? '',
      d.createdDate ? new Date(d.createdDate).toLocaleDateString('tr-TR') : ''
    ].map(cell).join(';'));
    const blob = new Blob(['﻿' + [header.map(cell).join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const view = this.releaseOptions.find(o => o.value === this.releaseView())?.label ?? 'Tümü';
    a.download = `Gelen Evraklar - ${view}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Yönetici: atama (işleme alma) ya da kilit kontrolü yapmadan belge detayına gider. */
  goToDetail(id: string) {
    this.incomingDocumentService.setSelectedIncomingDocument(id);
    this.incomingDocumentService.setIncomingDocumentUpdateType('1');
    this.router.navigate(['/evrakkayit']);
  }

  // ---- Görüntüle: evrakın PDF'i pencerede ----
  /** url: gösterilen PDF; error: neden gösterilemediği; ikisi de boşken yükleniyor */
  readonly pdfPreview = signal<{ item: DocumentRow; url: SafeResourceUrl | null; error?: string } | null>(null);
  /** showModal() ile üst katmanda açılır; sol menü ve sayfa katmanları üstüne binemez */
  readonly pdfDialog = viewChild<ElementRef<HTMLDialogElement>>('pdfDialog');
  readonly #sanitizer = inject(DomSanitizer);
  #pdfObjectUrl: string | null = null;
  // Sayfadan çıkılınca açık PDF'in belleği bırakılır
  readonly #pdfCleanup = inject(DestroyRef).onDestroy(() => { if (this.#pdfObjectUrl) URL.revokeObjectURL(this.#pdfObjectUrl); });

  /** PDF yetkili istekle blob olarak indirilir; gerçekten PDF değilse görüntüleyici açılmaz, hata gösterilir. */
  async openPdf(item: DocumentRow): Promise<void> {
    this.closePdf();
    this.pdfDialog()?.nativeElement.showModal();
    if (!item.documentName) {
      this.pdfPreview.set({ item, url: null, error: 'Bu evraka henüz dosya (taranmış ya da yüklenmiş PDF) bağlanmamış.' });
      return;
    }
    this.pdfPreview.set({ item, url: null });

    let status = 0;
    try {
      const res = await firstValueFrom(this.incomingDocumentService.getPdfFile(item.documentName));
      status = res.status;
      if (res.body && await isPdfBlob(res.body)) {
        if (this.pdfPreview()?.item !== item) return;
        this.#pdfObjectUrl = pdfObjectUrl(res.body);
        this.pdfPreview.set({ item, url: this.#sanitizer.bypassSecurityTrustResourceUrl(this.#pdfObjectUrl + '#zoom=100') });
        return;
      }
    } catch (err: any) {
      status = err?.status ?? 0;
    }
    if (this.pdfPreview()?.item !== item) return;
    this.pdfPreview.set({
      item, url: null,
      error: status === 404 ? 'Evrakın dosyası sunucuda bulunamadı.'
        : status === 401 ? 'Oturum süresi dolmuş olabilir, sayfayı yenileyin.'
        : `Belge açılamadı${status ? ' (' + status + ')' : ''}.`
    });
  }

  closePdf(): void {
    if (this.#pdfObjectUrl) {
      URL.revokeObjectURL(this.#pdfObjectUrl);
      this.#pdfObjectUrl = null;
    }
    this.pdfPreview.set(null);
    const dialog = this.pdfDialog()?.nativeElement;
    if (dialog?.open) dialog.close();
  }

  /** Pencere içeriği dialog'u tamamen doldurur; dialog'un kendisine düşen tıklama arka plana yapılmıştır */
  onPdfDialogClick(event: MouseEvent): void {
    if (event.target === this.pdfDialog()?.nativeElement) this.closePdf();
  }

  /** Pencereden Evrak Kayıt ekranına geçiş */
  openPdfInRecord(): void {
    const id = this.pdfPreview()?.item.id;
    this.closePdf();
    if (id) this.goToDetail(id);
  }

  goToProcess(id: string) {
    this.incomingDocumentService.setSelectedIncomingDocument(id);
    this.router.navigate(['/surecler']);
  }

  goToZimmet(id: string) {
    this.incomingDocumentService.setZimmetIncomingDocument(id);
    this.router.navigate(['/zimmet']);
  }

  // Yayın durumu (submissionStatus; bkz. publishstatus.model)
  readonly isPublished = isPublished;
  readonly isPublishing = isPublishing;
  readonly isPublishFailed = isPublishFailed;
  readonly publishStatusLabel = publishStatusLabel;

  initials(fullName?: string | null): string {
    const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const first = parts[0].charAt(0);
    const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return `${first}${last}`.toLocaleUpperCase('tr');
  }

  // ---- Evrak Bilgileri popup ----
  // Gelen Evraklar (scanlist) listesindeki popup'ın aynısı. Ek bilgisi gibi alanlar liste
  // yanıtında eksik olabileceğinden evrak GetById ile tazelenir.
  readonly infoVisible = signal(false);
  readonly infoLoading = signal(false);
  readonly infoDoc = signal<DocumentRow | null>(null);

  readonly infoView = computed(() => {
    const d = this.infoDoc();
    if (!d) return null;
    const text = (v: unknown) => (v === null || v === undefined || v === '' ? '-' : String(v));
    const date = (v?: string | Date | null) => v ? new Date(v).toLocaleDateString('tr-TR') : '-';
    const dateTime = (v?: string | Date | null) => v
      ? new Date(v).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '-';
    const languages: Record<number, string> = { 1: 'Türkçe', 2: 'İngilizce' };
    const ocr = d.ocrStatus ?? 0;

    return {
      qrCode: text(d.qrCode),
      subject: d.subject?.trim() || '',
      documentType: text(DocumentTypeLabels[d.documentTypeId as keyof typeof DocumentTypeLabels]),
      documentDate: date(d.documentDate),
      orginalNo: text(d.orginalNo),
      notes: d.notes?.trim() || '',

      security: {
        label: text(this.securityDegreeMap[d.securityDegree]),
        icon: this.securityDegreeIconMap[d.securityDegree] || 'help',
        tier: this.securityDegreeBadgeClassMap[d.securityDegree] || 'degree-tier-1'
      },
      urgency: {
        label: text(d.urgencyDegree != null ? this.urgencyDegreeMap[d.urgencyDegree] : null),
        initial: (d.urgencyDegree != null && this.urgencyDegreeInitialMap[d.urgencyDegree]) || '-',
        tier: (d.urgencyDegree != null && this.urgencyDegreeBadgeClassMap[d.urgencyDegree]) || 'degree-tier-1'
      },
      action: {
        label: actionRequiredLabel(d.actionRequired),
        icon: actionRequiredIcon(d.actionRequired),
        cls: actionRequiredBadgeClass(d.actionRequired)
      },

      from: text(this.fromName(d)),
      // Nereye: tam adlar; üzerine gelince alt alta
      to: text(this.toName(d, false)),
      toTitle: this.toTitle(d),

      pageCount: d.pageCount != null && String(d.pageCount) !== '' ? String(d.pageCount) : '-',
      hasAttachment: d.hasAttachment ?? null,
      attachmentDescription: d.attachmentDescription?.trim() || '',
      electronicCopy: d.electronicCopy === true ? 'Var' : d.electronicCopy === false ? 'Yok' : '-',
      language: text(languages[d.languageId]),
      hasFile: !!d.documentName,

      status: [
        { label: 'Durum', value: text(DOCUMENT_STATUS_LABELS[d.status]), tone: d.status === 3 ? 'success' : d.status === 1 ? 'info' : 'neutral' },
        {
          label: 'Yayın', value: publishStatusLabel(d),
          tone: isPublished(d) ? 'success' : isPublishFailed(d) ? 'danger' : isPublishing(d) ? 'warning' : 'neutral'
        },
        { label: 'OCR', value: OCR_STATUS_LABELS[ocr] ?? '-', tone: ocr === 1 ? 'success' : ocr === 2 ? 'danger' : 'warning' }
      ],

      meta: [
        { icon: 'person', label: 'Atanan Personel', value: text(d.currentAssignmentUser) },
        { icon: 'calendar_add_on', label: 'Oluşturulma', value: dateTime(d.createdDate) },
        { icon: 'update', label: 'Son Güncelleme', value: dateTime(d.updateDate) }
      ]
    };
  });

  /** Evrak Bilgileri popup'ında açık sekme; her açılışta Evrak Bilgileri ile başlar */
  readonly infoTab = signal<'info' | 'process' | 'zimmet'>('info');

  // Süreçler ve Zimmet Geçmişi sekmeleri ilk seçildiklerinde yüklenir; aynı evrakta sekme değişince yeniden yüklenmez
  setInfoTab(tab: 'info' | 'process' | 'zimmet'): void {
    this.infoTab.set(tab);
    const doc = this.infoDoc();
    if (!doc?.id) return;
    if (tab === 'process' && (this.processDoc()?.id !== doc.id || this.processFailed())) {
      this.#loadProcess(doc);
    }
    if (tab === 'zimmet' && (this.zimmetHistoryDoc()?.id !== doc.id || this.zimmetHistoryFailed())) {
      this.#loadZimmetHistory(doc);
    }
  }

  openInfoProcessPage(): void {
    const id = this.infoDoc()?.id;
    this.closeInfo();
    if (id) this.goToProcess(id);
  }

  openInfo(item: DocumentRow): void {
    if (!item.id) return;
    this.infoDoc.set(item);
    this.infoTab.set('info');
    this.infoVisible.set(true);
    this.infoLoading.set(true);

    // GetById alıcıları döndürmez; "Nereye" listesi GetDistributions'tan eklenir
    this.incomingDocumentService.getIncomingDocumentWithDistributions(item.id).subscribe({
      next: (fresh) => {
        // Atanan personelin adı yalnızca liste satırında gelir; tazelenen kayda taşınır.
        // Alıcılar okunamadıysa liste satırındaki distributions kullanılır.
        if (fresh) this.infoDoc.set({
          ...fresh,
          distributions: fresh.distributions ?? item.distributions,
          currentAssignmentUser: fresh.currentAssignmentUser ?? item.currentAssignmentUser
        });
        this.infoLoading.set(false);
      },
      error: (err) => {
        // Tazelenemezse liste satırındaki bilgilerle gösterilir
        console.error('Evrak bilgileri alınamadı:', err);
        this.infoLoading.set(false);
      }
    });
  }

  closeInfo(): void {
    this.infoVisible.set(false);
  }

  // Popup'tan Evrak Kayıt ekranına geçiş
  openInfoDetail(): void {
    const id = this.infoDoc()?.id;
    this.closeInfo();
    if (id) this.goToDetail(id);
  }

  // ---- Süreçler sekmesi ----
  // Adım gruplama, ikon ve renk kuralları Süreçler sayfasıyla ortaktır (models/process-step.ts).
  readonly processLoading = signal(false);
  readonly processFailed = signal(false);
  readonly processDoc = signal<IncomingDocumentModel | null>(null);
  readonly processSteps = signal<ProcessStep[]>([]);
  readonly processTypeIcon = processTypeIcon;
  readonly processTypeTone = processTypeTone;
  readonly processMilestoneKind = processMilestoneKind;

  #loadProcess(item: IncomingDocumentModel): void {
    if (!item.id) return;
    const id = item.id;
    this.usersRequested.set(true);
    this.processDoc.set(item);
    this.processSteps.set([]);
    this.processFailed.set(false);
    this.processLoading.set(true);

    this.transactionService.getTransactionsByDocumentId(id).subscribe({
      next: (res) => {
        // Bu arada başka evrak açıldıysa eski cevap yazılmaz
        if (this.processDoc()?.id !== id) return;
        this.processSteps.set(buildProcessSteps(sortProcessTransactions(res)));
        this.processLoading.set(false);
      },
      error: (err) => {
        if (this.processDoc()?.id !== id) return;
        console.error('Süreç bilgileri alınamadı:', err);
        this.processFailed.set(true);
        this.processLoading.set(false);
      }
    });
  }

  // ---- Zimmet Geçmişi sekmesi ----
  // Gelen Evraklar (scanlist) listesindeki Zimmet Geçmişi popup'ının içeriği: evrakın mevcut ve geçmiş
  // zimmetleri salt okunur gösterilir.
  readonly zimmetHistoryLoading = signal(false);
  readonly zimmetHistoryFailed = signal(false);
  readonly zimmetHistoryDoc = signal<IncomingDocumentModel | null>(null);
  readonly zimmetHistory = signal<DocumentAllocationModel[]>([]);
  readonly activeZimmet = computed(() => this.zimmetHistory().find(h => h.isActive) ?? null);
  readonly zimmetHistoryExpanded = signal(true);
  readonly allocationStatusLabels: Record<number, string> = AllocationStatusLabels;

  // Kişi adının yanında "(Birim kısa adı / Unvan)"; boş olan parça yazılmaz. Kullanıcı listesi popup ilk açıldığında yüklenir
  private readonly usersRequested = signal(false);
  readonly usersResult = httpResource<UserModel[]>(() => this.usersRequested() ? 'api/Users/GetAll?onlyWithRoles=true' : undefined);
  readonly userMetaMap = computed(() => {
    const map: Record<string, string> = {};
    for (const u of this.usersResult.value() ?? []) {
      const short = u.departmentShortName?.trim() || u.departmentName?.trim();
      const meta = [short, u.titleName?.trim()].filter(Boolean).join(' / ');
      if (u.id && meta) map[u.id.toLowerCase()] = meta;
    }
    return map;
  });

  /** "Birim / Unvan"; kartlarda ve "Devreden / Teslim eden" satırında ad soyadın altında küçük gösterilir */
  personMeta(a: { userId?: string | null }): string | null {
    return a.userId ? this.userMetaMap()[a.userId.toLowerCase()] ?? null : null;
  }

  // Süreç kayıtları (DocumentTransactionDto) kişi Id'si taşımıyor, yalnızca ad soyad; bu yüzden ad soyaddan eşlenir.
  // Aynı ada sahip birden fazla kullanıcı varsa belirsiz olduğundan bilgi gösterilmez.
  private readonly userMetaByName = computed(() => {
    const map: Record<string, string | null> = {};
    for (const u of this.usersResult.value() ?? []) {
      const key = this.nameKey(`${u.name ?? ''} ${u.surname ?? ''}`);
      if (!key) continue;
      const meta = u.id ? this.userMetaMap()[u.id.toLowerCase()] ?? null : null;
      map[key] = key in map ? null : meta;
    }
    return map;
  });

  private nameKey(name?: string | null): string {
    return (name ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr');
  }

  personMetaByName(name?: string | null): string | null {
    const key = this.nameKey(name);
    return key ? this.userMetaByName()[key] ?? null : null;
  }

  readonly allocationStatusIcons: Record<number, string> = {
    [AllocationStatusEnum.IlkKayit]: 'post_add',
    [AllocationStatusEnum.Devir]: 'swap_horiz',
    [AllocationStatusEnum.Teslim]: 'handshake',
    [AllocationStatusEnum.Arsiv]: 'inventory_2',
    [AllocationStatusEnum.TeslimAlindi]: 'move_to_inbox',
    [AllocationStatusEnum.KargoyaVerildi]: 'local_shipping',
    [AllocationStatusEnum.DevirAlindi]: 'how_to_reg'
  };

  readonly allocationStatusClass: Record<number, string> = {
    [AllocationStatusEnum.IlkKayit]: 'is-ilkkayit',
    [AllocationStatusEnum.Devir]: 'is-devir',
    [AllocationStatusEnum.Teslim]: 'is-teslim',
    [AllocationStatusEnum.Arsiv]: 'is-arsiv',
    [AllocationStatusEnum.TeslimAlindi]: 'is-teslimalindi',
    [AllocationStatusEnum.KargoyaVerildi]: 'is-kargo',
    [AllocationStatusEnum.DevirAlindi]: 'is-devir'
  };

  // Gelen evrak zimmet kaydı işlemi yapanı taşımadığından kişi zincirden bulunur:
  // kayıttan hemen önceki zimmetin sahibi evrakı devreden / teslim eden kişidir.
  readonly allocationActorLabels: Partial<Record<AllocationStatusEnum, string>> = {
    [AllocationStatusEnum.Devir]: 'Devreden',
    [AllocationStatusEnum.Teslim]: 'Teslim eden',
    [AllocationStatusEnum.TeslimAlindi]: 'Teslim eden',
    [AllocationStatusEnum.Arsiv]: 'Arşive kaldıran',
    [AllocationStatusEnum.KargoyaVerildi]: 'Kargoya veren',
    [AllocationStatusEnum.DevirAlindi]: 'Devreden'
  };

  readonly zimmetActors = computed(() => {
    const chronological = [...this.zimmetHistory()]
      .sort((a, b) => new Date(a.createdDate).getTime() - new Date(b.createdDate).getTime());
    const actors: Record<string, DocumentAllocationModel> = {};
    chronological.forEach((h, i) => {
      if (h.status === AllocationStatusEnum.IlkKayit || !this.allocationActorLabels[h.status]) return;
      const previous = chronological[i - 1];
      if (previous) actors[h.id] = previous;
    });
    return actors;
  });

  #loadZimmetHistory(item: IncomingDocumentModel): void {
    if (!item.id) return;
    const id = item.id;
    this.usersRequested.set(true);
    this.zimmetHistoryDoc.set(item);
    this.zimmetHistory.set([]);
    this.zimmetHistoryExpanded.set(true);
    this.zimmetHistoryFailed.set(false);
    this.zimmetHistoryLoading.set(true);

    this.allocationService.getByDocumentId(id).subscribe({
      next: (history) => {
        // Bu arada başka evrak açıldıysa eski cevap yazılmaz
        if (this.zimmetHistoryDoc()?.id !== id) return;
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
        if (this.zimmetHistoryDoc()?.id !== id) return;
        console.error('Zimmet geçmişi alınamadı:', err);
        this.zimmetHistoryFailed.set(true);
        this.zimmetHistoryLoading.set(false);
        this.#toast.showToast('Hata', 'Zimmet geçmişi alınamadı', 'error');
      }
    });
  }

  toggleZimmetHistoryExpanded(): void {
    this.zimmetHistoryExpanded.update(v => !v);
  }

  // ---- Evrak Yükle penceresi ----
  // Yönetici evrak numarası ve PDF ile gelen evrak yükler (UploadWithDocumentNumber):
  // numaraya ait evrak varsa dosya ona bağlanır, yoksa yeni evrak oluşturulur. Ardından
  // kaydı tamamlamak üzere Evrak Kayıt ekranı açılır. (Akış DocumentUploadFlow'da, scanlist ile ortak.)
  private readonly uploadFlow = inject(DocumentUploadFlow);
  readonly newUploadOpen = signal(false);
  readonly newUploadLoading = signal(false);

  openNewUpload(): void {
    this.newUploadOpen.set(true);
  }

  closeNewUpload(): void {
    if (this.newUploadLoading()) return;
    this.newUploadOpen.set(false);
  }

  confirmNewUpload({ qrCode, file }: { qrCode: string; file: File }): void {
    const userId = this.currentUserId;
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return;
    }
    if (this.newUploadLoading()) return;

    this.newUploadLoading.set(true);
    this.uploadFlow.runWithDocumentNumber(qrCode, file, userId).subscribe({
      next: (doc) => {
        this.newUploadLoading.set(false);
        this.newUploadOpen.set(false);
        if (doc?.id) {
          this.goToDetail(doc.id);
        } else {
          // Yükleme tamam ama evrak çekilemedi; listede görünsün
          this.loadDocuments();
        }
      },
      error: (err: DocumentNumberUploadError) => {
        this.newUploadLoading.set(false);
        if (err?.userMessage) this.#toast.showToast('Uyarı', err.userMessage, 'warning');
      }
    });
  }
}
