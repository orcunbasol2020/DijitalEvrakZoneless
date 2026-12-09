import { ChangeDetectionStrategy, Component, DestroyRef, LOCALE_ID, ViewEncapsulation, computed, effect, inject, signal, untracked } from '@angular/core';
import { DatePipe, formatDate } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { httpResource } from '@angular/common/http';
import { ActivatedRoute, ParamMap, Router } from '@angular/router';
import { FlexiToastService } from 'flexi-toast';
import GenericModel from '../../../components/generic-model/generic-model';
import { AtlasTransferDetail } from '../../../components/atlas-transfer-detail/atlas-transfer-detail';
import { AtlasErrorDetail } from '../../../components/atlas-error-detail/atlas-error-detail';
import { PagedResultDto } from '../users/login-logs/login-logs';
import { AtlasTransferQueueItem, AtlasTransferService, utc } from '../../services/atlas-transfer';
import { catchError, of } from 'rxjs';
import { IncomingDocumentService, incomingErrorMessage } from '../../services/incomingdocument';
import { Common } from '../../services/common';
import { RoleService } from '../../services/role-service';
import {
  DigitizationGroup,
  DigitizationSortField,
  DigitizationSource,
  DigitizationStageKey,
  DigitizationStep,
  DigitizationStepStatus,
  DigitizationTrackingItem,
  DigitizationTrackingStats
} from '../../models/digitization-tracking.model';

interface GroupDef {
  key: DigitizationGroup;
  /** Kart ve filtre başlığı (çoğul) */
  label: string;
  /** Tablodaki Durum rozeti (tekil) */
  badge: string;
  icon: string;
}

/** Özet kartları, Durum filtresi ve rozetler aynı gruplarla çalışır; her tarama tam bir gruba düşer. */
// Metinler kısa ve tek anlamlı: kart (çoğul), rozet (tekil) ve aşama adları aynı kelimeleri kullanır.
// Sekme sırası: sonuçlananlar önde, iş bekleyenler arkada; Tümü en sonda (şablonda)
const GROUPS: readonly GroupDef[] = [
  { key: 'published', label: 'Yayınlananlar', badge: 'Yayınlandı', icon: 'cloud_done' },
  { key: 'publishing', label: 'Aktarımda', badge: 'Aktarımda', icon: 'schedule_send' },
  { key: 'error', label: 'Aktarılamayanlar', badge: 'Aktarılamadı', icon: 'error' },
  { key: 'saved', label: 'Gönderilmeyi Bekleyenler', badge: 'Kaydedildi', icon: 'save' },
  { key: 'pending', label: 'Evrak No Eşleşmesi Bekleyenler', badge: 'Eşleşme bekliyor', icon: 'hourglass_empty' },
];

/** Ekran açılışında seçili grup: Atlas'a aktarılan evraklar */
const DEFAULT_GROUP: DigitizationGroup = 'published';

/**
 * İş bekleyen gruplar: tarama tarihine göre en eski üstte gelir (takılanlar önce görülsün).
 * Diğer gruplarda en yeni üstte.
 */
const OLDEST_FIRST_GROUPS: ReadonlySet<DigitizationGroup | ''> = new Set(['pending', 'saved', 'publishing']);

/** Liste ve kartlar bu aralıkla sessizce yenilenir (sekme görünürken). */
const AUTO_REFRESH_MS = 30_000;

interface StageDef {
  key: DigitizationStageKey;
  label: string;
  icon: string;
}

const STAGES: readonly StageDef[] = [
  { key: 'scanned', label: 'Tarandı', icon: 'scanner' },
  { key: 'qrRead', label: 'QR okundu', icon: 'qr_code_scanner' },
  { key: 'transferred', label: 'Takibe alındı', icon: 'move_to_inbox' },
  { key: 'saved', label: 'Kaydedildi', icon: 'save' },
  // "Yayınlandı" Atlas'a ulaşmış evrak içindir (rozet); bu aşama yalnızca Yayınla'ya basıldığını söyler
  { key: 'publishing', label: 'Yayına gönderildi', icon: 'publish' },
  { key: 'atlasDone', label: "Atlas'a aktarıldı", icon: 'cloud_done' },
];

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;

/** Bugünün yerel tarihi, date input biçiminde (yyyy-MM-dd). */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** yyyy-MM-dd günün yerel gece yarısını (gün kaydırılarak) UTC ISO metnine çevirir. */
function localDayStartIso(iso: string, addDays = 0): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d + addDays).toISOString();
}

@Component({
  imports: [GenericModel, FormsModule, DatePipe, AtlasTransferDetail, AtlasErrorDetail],
  templateUrl: './dijitallestirme-takip.html',
  styleUrls: [
    '../home/dashboard.css',
    '../../../components/atlas-transfer-detail/atlas-transfer-detail.css',
    './dijitallestirme-takip.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'closeAtlasDetail(); hideStepTip()',
    '(window:scroll)': 'hideStepTip()'
  }
})
export default class DijitallestirmeTakip {
  readonly #atlasService = inject(AtlasTransferService);
  readonly #toast = inject(FlexiToastService);
  readonly #common = inject(Common);
  readonly #locale = inject(LOCALE_ID);
  readonly #router = inject(Router);
  readonly #route = inject(ActivatedRoute);
  readonly #roleService = inject(RoleService);
  readonly #incomingDocumentService = inject(IncomingDocumentService);

  /** Taranmış Evraklar (scanneddocument) sayfasının rolü; route tanımıyla aynı. Roller oturumdan okunur, sayfa açıkken değişmez. */
  readonly canOpenPool = this.#roleService.has('Gelen Evrak');

  readonly stages = STAGES;
  readonly groups = GROUPS;
  readonly pageSizeOptions = PAGE_SIZE_OPTIONS;
  readonly today = todayIso();

  readonly stepStatusLabel: Record<DigitizationStepStatus, string> = {
    completed: 'Tamamlandı',
    processing: 'Sürüyor',
    error: 'Hata',
    pending: 'Bekliyor',
    skipped: 'Uygulanmaz',
    warning: 'Barkod okunamadı'
  };

  readonly stepStatusIcon: Record<DigitizationStepStatus, string> = {
    completed: 'check',
    processing: 'sync',
    error: 'close',
    pending: '',
    skipped: 'remove',
    warning: 'priority_high'
  };

  readonly sourceLabel: Record<DigitizationSource, string> = {
    evrak: 'Evrak',
    nota: 'Nota'
  };

  // ---- Filtreler (sunucu tarafında uygulanır) ----
  readonly searchInput = signal('');
  readonly search = signal('');
  /** '' = tümü ("Tümü" kartı). Ekran Yayınlananlar ile açılır; Filtreleri temizle de buna döner. */
  readonly groupFilter = signal<DigitizationGroup | ''>(DEFAULT_GROUP);
  readonly sourceFilter = signal<DigitizationSource | ''>('');
  readonly startDate = signal('');
  readonly endDate = signal('');

  readonly sortBy = signal<DigitizationSortField>('scannedAt');
  readonly sortDir = signal<'asc' | 'desc'>(this.#defaultDir(DEFAULT_GROUP));

  /** Tarama tarihinde varsayılan yön: iş bekleyen gruplarda en eski, diğerlerinde en yeni üstte. */
  #defaultDir(group: DigitizationGroup | ''): 'asc' | 'desc' {
    return OLDEST_FIRST_GROUPS.has(group) ? 'asc' : 'desc';
  }

  readonly pageSize = signal<number>(10);
  readonly currentPage = signal(1);

  #searchTimer: ReturnType<typeof setTimeout> | undefined;

  readonly isFiltering = computed(() =>
    !!this.search().trim() || this.groupFilter() !== DEFAULT_GROUP || !!this.sourceFilter() || !!this.startDate() || !!this.endDate());

  // ---- Filtre paneli: kapalı açılır. Durum sekmelerle, arama her zaman açık kutuyla seçildiği için
  // rozette yalnızca paneldeki süzgeçler (kaynak, tarih) sayılır ----
  readonly filtersOpen = signal(false);

  readonly activeFilterCount = computed(() =>
    (this.sourceFilter() ? 1 : 0) + (this.startDate() || this.endDate() ? 1 : 0));

  toggleFilters(): void {
    this.filtersOpen.update(open => !open);
  }

  // ---- Seçim adres çubuğunda: Taranmış Evraklar'a ya da Evrak Kayıt'a gidip geri dönünce aynı kart,
  // sayfa, sıralama ve filtrelerle açılır. Varsayılan değerler adrese yazılmaz. ----
  readonly #urlState = computed<Record<string, string | null>>(() => {
    const group = this.groupFilter();
    return {
      group: group === DEFAULT_GROUP ? null : (group || 'all'),
      q: this.search().trim() || null,
      source: this.sourceFilter() || null,
      from: this.startDate() || null,
      to: this.endDate() || null,
      sort: this.sortBy() === 'scannedAt' ? null : this.sortBy(),
      // Yön, seçili grubun varsayılanından farklıysa yazılır
      dir: this.sortBy() === 'scannedAt' && this.sortDir() === this.#defaultDir(group) ? null : this.sortDir(),
      page: this.currentPage() > 1 ? String(this.currentPage()) : null,
      size: this.pageSize() === 10 ? null : String(this.pageSize())
    };
  });

  constructor() {
    this.#restoreFromUrl(this.#route.snapshot.queryParamMap);
    this.#startAutoRefresh();
    this.#loadQueue();
    this.#loadMaxTryCount();

    effect(() => {
      const queryParams = this.#urlState();
      untracked(() => this.#router.navigate([], { relativeTo: this.#route, queryParams, replaceUrl: true }));
    });

    // Adresten gelen sayfa, kayıtlar azaldığı için artık yoksa son sayfaya geçilir
    effect(() => {
      if (!this.result.hasValue()) return;
      const { items, totalCount } = this.result.value();
      if (!items?.length && totalCount > 0 && untracked(this.currentPage) > 1) {
        this.currentPage.set(Math.max(1, Math.ceil(totalCount / untracked(this.pageSize))));
      }
    });
  }

  #restoreFromUrl(params: ParamMap): void {
    const group = params.get('group');
    if (group === 'all') this.groupFilter.set('');
    else if (GROUPS.some(g => g.key === group)) this.groupFilter.set(group as DigitizationGroup);

    const q = params.get('q')?.trim();
    if (q) {
      this.searchInput.set(q);
      this.search.set(q);
    }

    const source = params.get('source');
    if (source === 'evrak' || source === 'nota') this.sourceFilter.set(source);

    const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const from = params.get('from');
    const to = params.get('to');
    if (isDay(from)) this.startDate.set(from);
    if (isDay(to)) this.endDate.set(to);

    const sort = params.get('sort');
    if (sort === 'documentNumber' || sort === 'documentName' || sort === 'source' || sort === 'status') this.sortBy.set(sort);
    const dir = params.get('dir');
    if (dir === 'asc' || dir === 'desc') this.sortDir.set(dir);
    else this.sortDir.set(this.sortBy() === 'scannedAt' ? this.#defaultDir(this.groupFilter()) : 'asc');

    const size = Number(params.get('size'));
    if ((PAGE_SIZE_OPTIONS as readonly number[]).includes(size)) this.pageSize.set(size);

    const page = Number(params.get('page'));
    if (Number.isInteger(page) && page > 1) this.currentPage.set(page);

    // Panel filtresi varsa panel açık gelir
    if (this.activeFilterCount() > 0) this.filtersOpen.set(true);
  }

  readonly rangeError = computed(() => {
    const start = this.startDate();
    const end = this.endDate();
    return start && end && end < start ? 'Bitiş tarihi başlangıç tarihinden önce olamaz.' : null;
  });

  // ---- Liste ----
  readonly result = httpResource<PagedResultDto<DigitizationTrackingItem>>(() => {
    if (this.rangeError()) return undefined;
    const p = new URLSearchParams();
    const search = this.search().trim();
    if (search) p.set('search', search);
    if (this.groupFilter()) p.set('group', this.groupFilter());
    if (this.sourceFilter()) p.set('source', this.sourceFilter());
    // Tarama tarihleri UTC'dir: seçilen günler yerel gece yarısına göre gönderilir; bitiş günü
    // dahil olsun diye bir sonraki günün başlangıcı verilir.
    if (this.startDate()) p.set('dateFrom', localDayStartIso(this.startDate()));
    if (this.endDate()) p.set('dateTo', localDayStartIso(this.endDate(), 1));
    p.set('sortBy', this.sortBy());
    p.set('sortDir', this.sortDir());
    p.set('page', String(this.currentPage()));
    p.set('pageSize', String(this.pageSize()));
    return `api/ScannedDocuments/GetDigitizationTracking?${p.toString()}`;
  });

  // Not: hata durumundaki bir resource'ta value() istisna fırlatır; önce hasValue() ile bakılır.
  readonly rows = computed(() => this.result.hasValue() ? (this.result.value().items ?? []) : []);
  readonly totalCount = computed(() => this.result.hasValue() ? (this.result.value().totalCount ?? 0) : 0);
  readonly loading = computed(() => this.result.isLoading());
  readonly error = computed(() => this.result.error());

  // ---- Özet kartları: yalnızca açılışta, Yenile'de ve Yeniden Dene sonrası yüklenir ----
  readonly statsResource = httpResource<DigitizationTrackingStats>(() => 'api/ScannedDocuments/GetDigitizationTrackingStats');

  readonly stats = computed<DigitizationTrackingStats>(() =>
    this.statsResource.hasValue()
      ? this.statsResource.value()
      : { total: 0, pending: 0, saved: 0, publishing: 0, published: 0, error: 0 });
  readonly statsLoaded = computed(() => this.statsResource.hasValue());

  // ---- Sayfalama (sunucu) ----
  readonly totalPages = computed(() =>
    Math.max(1, Math.ceil(this.totalCount() / this.pageSize())));

  readonly pageNumbers = computed(() => {
    const total = this.totalPages();
    const current = Math.min(this.currentPage(), total);
    const delta = 2;
    const from = Math.max(1, current - delta);
    const to = Math.min(total, current + delta);
    const range: number[] = [];
    for (let i = from; i <= to; i++) range.push(i);
    return range;
  });

  readonly pageRangeStart = computed(() =>
    this.totalCount() === 0 ? 0 : (this.currentPage() - 1) * this.pageSize() + 1);

  readonly pageRangeEnd = computed(() =>
    Math.min(this.currentPage() * this.pageSize(), this.totalCount()));

  goToPage(page: number): void {
    const clamped = Math.min(Math.max(page, 1), this.totalPages());
    if (clamped === this.currentPage()) return;
    this.currentPage.set(clamped);
    this.expandedId.set(null);
  }

  setPageSize(value: number | string): void {
    this.pageSize.set(Number(value));
    this.#resetPage();
  }

  // ---- Filtre değişimleri ----
  /** Yazarken her tuşta istek atmamak için 400 ms beklenir. */
  setSearch(value: string): void {
    this.searchInput.set(value);
    clearTimeout(this.#searchTimer);
    this.#searchTimer = setTimeout(() => {
      this.search.set(value);
      this.#resetPage();
    }, 400);
  }

  clearSearch(): void {
    clearTimeout(this.#searchTimer);
    this.searchInput.set('');
    this.search.set('');
    this.#resetPage();
  }

  setGroup(value: DigitizationGroup | ''): void {
    this.groupFilter.set(value);
    // Tarihe göre sıralıyken yön grubun varsayılanına döner (bekleyenlerde en eski üstte)
    if (this.sortBy() === 'scannedAt') this.sortDir.set(this.#defaultDir(value));
    this.#resetPage();
  }

  setSource(value: DigitizationSource | ''): void {
    this.sourceFilter.set(value);
    this.#resetPage();
  }

  setStartDate(value: string): void {
    this.startDate.set(value ?? '');
    this.#resetPage();
  }

  setEndDate(value: string): void {
    this.endDate.set(value ?? '');
    this.#resetPage();
  }

  clearFilters(): void {
    clearTimeout(this.#searchTimer);
    this.searchInput.set('');
    this.search.set('');
    this.groupFilter.set(DEFAULT_GROUP);
    this.sourceFilter.set('');
    this.startDate.set('');
    this.endDate.set('');
    this.sortBy.set('scannedAt');
    this.sortDir.set(this.#defaultDir(DEFAULT_GROUP));
    this.#resetPage();
  }

  toggleSort(field: DigitizationSortField): void {
    if (this.sortBy() === field) {
      this.sortDir.set(this.sortDir() === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortBy.set(field);
      // Tarih ilk tıklamada grubun varsayılanında (bekleyenlerde en eski), metin alanları A'dan Z'ye
      this.sortDir.set(field === 'scannedAt' ? this.#defaultDir(this.groupFilter()) : 'asc');
    }
    this.#resetPage();
  }

  sortIcon(field: DigitizationSortField): string {
    if (this.sortBy() !== field) return 'unfold_more';
    return this.sortDir() === 'asc' ? 'arrow_upward' : 'arrow_downward';
  }

  ariaSort(field: DigitizationSortField): 'ascending' | 'descending' | 'none' {
    if (this.sortBy() !== field) return 'none';
    return this.sortDir() === 'asc' ? 'ascending' : 'descending';
  }

  refresh(): void {
    this.result.reload();
    this.statsResource.reload();
    this.#loadQueue();
  }

  // ---- Tekrar denenen aktarımlar ----
  // Geçici hata alan evrak "Aktarımda" grubunda kalır ve arka planda yeniden denenir. Kaç kez
  // denendiği, sonraki deneme ve son hata kuyruk ucundan (GetQueue) okunup satırla eşlenir.
  // Okunamazsa (yetki, bağlantı) satırda yalnızca durum kalır.
  readonly #queue = signal<ReadonlyMap<string, AtlasTransferQueueItem>>(new Map());
  readonly #maxTryCount = signal<number | null>(null);

  #loadQueue(): void {
    this.#atlasService.getQueue().pipe(catchError(() => of(null))).subscribe(list => {
      if (!list) return;
      this.#queue.set(new Map(list.map(q => [q.documentId.toLowerCase(), q])));
    });
  }

  #loadMaxTryCount(): void {
    this.#atlasService.getStatus().pipe(catchError(() => of(null)))
      .subscribe(s => this.#maxTryCount.set(s?.maxTryCount ?? null));
  }

  /** Aktarımda olup en az bir kez başarısız olmuş evrak: "2/5 deneme başarısız · sonraki 14:30" ve son hata. */
  retryInfo(row: DigitizationTrackingItem): { text: string; error: string | null } | null {
    if (this.groupOf(row) !== 'publishing' || !row.incomingDocumentId) return null;
    const q = this.#queue().get(row.incomingDocumentId.toLowerCase());
    if (!q || !q.tryCount || (!q.lastError && !q.nextAttemptAt)) return null;
    const max = this.#maxTryCount();
    const parts = [`${q.tryCount}${max ? '/' + max : ''} deneme başarısız`];
    const next = utc(q.nextAttemptAt);
    if (next) parts.push(`sonraki ${formatDate(next, 'HH:mm', this.#locale)}`);
    return { text: parts.join(' · '), error: q.lastError?.trim() || null };
  }

  // ---- Otomatik yenileme ve son güncelleme ----
  // Takip ekranı açık dururken aşamalar ilerler; liste ve kartlar 30 sn'de bir sessizce okunur.
  // Sekme arka plandayken ya da bir istek sürerken atlanır. Açık satır ve sayfa korunur.
  readonly lastUpdated = signal<Date | null>(null);

  #startAutoRefresh(): void {
    const timer = setInterval(() => {
      if (document.hidden || this.result.isLoading() || this.statsResource.isLoading()) return;
      this.refresh();
    }, AUTO_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    effect(() => {
      if (this.result.hasValue() && !this.result.isLoading()) {
        this.result.value();
        untracked(() => this.lastUpdated.set(new Date()));
      }
    });
  }

  #resetPage(): void {
    this.currentPage.set(1);
    this.expandedId.set(null);
  }

  // ---- Detay satırı ----
  readonly expandedId = signal<string | null>(null);

  // ---- Süreç bilgi kartı ----
  // Tablo kaydırılabilir kutuda; kartın kesilmemesi için position:fixed tek kart, simgenin üstünde
  // (sayfanın üstüne yakınsa altında) açılır. Kaydırmada kapanır.
  readonly stepTip = signal<{
    x: number; y: number; below: boolean;
    status: DigitizationStepStatus; icon: string; title: string;
    statusText: string | null; date: string | null; elapsed: string | null; note: string | null;
  } | null>(null);

  showStepTip(event: Event, row: DigitizationTrackingItem, index: number): void {
    const stage = STAGES[index];
    const step = row.steps[stage.key];
    const rect = (event.currentTarget as HTMLElement).querySelector('.dt-step-dot')?.getBoundingClientRect()
      ?? (event.currentTarget as HTMLElement).getBoundingClientRect();
    const below = rect.top < 150;
    this.stepTip.set({
      x: rect.left + rect.width / 2,
      y: below ? rect.bottom + 10 : rect.top - 10,
      below,
      status: step.status,
      icon: step.status === 'error' ? 'priority_high' : stage.icon,
      title: this.stageLabel(row, stage),
      // Tamamlanan aşamada durum yazılmaz; ad ve tarih yeter
      statusText: step.status === 'completed' ? null : (this.stepStatusText(row, stage.key) || null),
      date: step.date ? formatDate(step.date, 'dd.MM.yyyy HH:mm', this.#locale) : null,
      elapsed: this.elapsedText(row, index),
      note: this.stepNote(row, stage.key)
    });
  }

  hideStepTip(): void {
    if (this.stepTip()) this.stepTip.set(null);
  }

  toggleDetail(id: string): void {
    this.expandedId.set(this.expandedId() === id ? null : id);
  }

  // ---- Atlas penceresi: Hata Detayı (hatanın tam metni) ya da Aktarım detayı (paketler, denemeler) ----
  // Hatalı satırda önce neden gösterilir; Yeniden Dene pencerenin altındadır, neden görülmeden denenmesin.
  readonly atlasModal = signal<{ row: DigitizationTrackingItem; view: 'errors' | 'transfer' } | null>(null);

  openAtlasDetail(row: DigitizationTrackingItem, event?: Event): void {
    event?.stopPropagation();
    if (row.incomingDocumentId) this.atlasModal.set({ row, view: 'transfer' });
  }

  openErrorDetail(row: DigitizationTrackingItem, event?: Event): void {
    event?.stopPropagation();
    if (row.incomingDocumentId) this.atlasModal.set({ row, view: 'errors' });
  }

  setAtlasView(view: 'errors' | 'transfer'): void {
    this.atlasModal.update(m => m ? { ...m, view } : m);
  }

  closeAtlasDetail(): void {
    this.atlasModal.set(null);
  }

  /** Pencereden Yeniden Dene: başarılıysa pencere kapanır, liste yenilenir. */
  retryFromModal(): void {
    const m = this.atlasModal();
    if (!m) return;
    this.retry(m.row, undefined, () => this.closeAtlasDetail());
  }

  /** Detay penceresinden Yeniden Dene yapıldı. */
  afterAtlasChanged(): void {
    this.refresh();
  }

  // ---- Yeniden dene (yalnızca hatalı Atlas aktarımı) ----
  readonly retrying = signal<ReadonlySet<string>>(new Set());

  isRetrying(row: DigitizationTrackingItem): boolean {
    return this.retrying().has(row.scannedDocumentId);
  }

  retry(row: DigitizationTrackingItem, event?: Event, onSuccess?: () => void): void {
    event?.stopPropagation();
    const userId = this.#common.user()?.id;
    if (!row.canRetryAtlasTransfer || !row.incomingDocumentId || !userId || this.isRetrying(row)) return;

    this.#setRetrying(row.scannedDocumentId, true);
    this.#atlasService.retry(row.incomingDocumentId, userId).subscribe({
      next: res => {
        this.#setRetrying(row.scannedDocumentId, false);
        this.#toast.showToast('Yeniden sıraya alındı', res?.message || 'Evrak yeniden Atlas aktarım sırasına alındı.', 'success');
        onSuccess?.();
        this.refresh();
      },
      error: err => {
        this.#setRetrying(row.scannedDocumentId, false);
        this.#toast.showToast('Yeniden sıraya alınamadı',
          incomingErrorMessage(err, 'Evrak yeniden Atlas aktarım sırasına alınamadı.'), 'error');
      }
    });
  }

  #setRetrying(id: string, on: boolean): void {
    this.retrying.update(set => {
      const next = new Set(set);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  }

  // ---- Görüntüleme yardımcıları ----
  step(row: DigitizationTrackingItem, key: DigitizationStageKey): DigitizationStep {
    return row.steps[key];
  }

  /** QR aşaması barkod okunmadan (elle eşleştirmeyle) tamamlandıysa uyarı olarak gösterilir. */
  stepView(row: DigitizationTrackingItem, key: DigitizationStageKey): DigitizationStepStatus {
    return row.steps[key].status;
  }

  /** Barkod okunamadıysa (uyarı, hata değil) QR aşamasının başlığı buna göre değişir. */
  stageLabel(row: DigitizationTrackingItem, stage: StageDef): string {
    if (stage.key === 'qrRead' && row.steps.qrRead.status === 'warning') return 'QR okunamadı';
    if (stage.key === 'atlasDone' && row.steps.atlasDone.status === 'error') return 'Aktarılamadı';
    return stage.label;
  }

  /** Satırın grubu; group alanını henüz dönmeyen backend için aşamalardan çıkarılır (kural backend'le aynı). */
  groupOf(row: DigitizationTrackingItem): DigitizationGroup {
    if (row.group) return row.group;
    if (!row.incomingDocumentId) return 'pending';
    if (row.steps.atlasDone.status === 'error') return 'error';
    if (row.steps.atlasDone.status === 'completed') return 'published';
    if (row.steps.publishing.status === 'processing') return 'publishing';
    return 'saved';
  }

  /**
   * Durum sütunu: tek, kısa ve tek anlamlı metin. Ayrıntı (QR okunamadı, bekleme süresi, hata nedeni)
   * rozette değil; ipucunda, Manuel eşleştir düğmesinde ya da hata satırında.
   * Eşleşme bekliyor · Kayıt bekliyor / Kaydedildi · Sırada / Aktarılıyor · Yayınlandı · Aktarılamadı
   */
  statusBadge(row: DigitizationTrackingItem): { label: string; icon: string; tone: string; spin: boolean; sub: string | null } {
    const group = this.groupOf(row);
    const def = GROUPS.find(g => g.key === group)!;

    switch (group) {
      case 'pending':
        return { label: def.badge, icon: def.icon, tone: 'pending', spin: false, sub: null };
      case 'saved':
        // Takibe alınmış ama kaydı tamamlanmamış evrak kayıt bekler
        return row.steps.saved.status === 'completed'
          ? { label: 'Kaydedildi', icon: 'save', tone: 'saved', spin: false, sub: null }
          : { label: 'Kayıt bekliyor', icon: 'edit_document', tone: 'saved', spin: false, sub: null };
      case 'publishing': {
        // Aktarım sürüyorsa simge döner
        const transferring = row.steps.publishing.note === 'Aktarılıyor';
        return transferring
          ? { label: 'Aktarılıyor', icon: 'sync', tone: 'publishing', spin: true, sub: null }
          : { label: 'Sırada', icon: def.icon, tone: 'publishing', spin: false, sub: null };
      }
      case 'published':
        return { label: def.badge, icon: def.icon, tone: 'completed', spin: false, sub: null };
      case 'error':
        // Neden rozetin altında kısa metin olarak (errorText) gösterilir
        return { label: def.badge, icon: def.icon, tone: 'error', spin: false, sub: null };
    }
  }

  /** Hatalı satırda gösterilen kısa neden (Atlas aşamasının notu); tamamı Hata Detayı'nda. */
  errorText(row: DigitizationTrackingItem): string | null {
    return this.groupOf(row) === 'error' ? (row.steps.atlasDone.note?.trim() || null) : null;
  }

  /**
   * Durum rozetinin ipucu: satır bu aşamada ne kadar süredir bekliyor. Havuzdaki tarama tarandığından,
   * kaydedilen evrak kaydından (ya da takibe aktarılmasından), yayındaki evrak yayınlandığından beri.
   * Tamamlanan ve hatalı satırda ipucu yok.
   */
  waitingTooltip(row: DigitizationTrackingItem): string | null {
    const group = this.groupOf(row);
    const since =
      group === 'pending' ? row.steps.scanned.date
      : group === 'saved' ? (row.steps.saved.date ?? row.steps.transferred.date)
      : group === 'publishing' ? (row.steps.publishing.date ?? row.steps.saved.date)
      : null;
    if (!since) return null;

    const hours = Math.max(0, (Date.now() - new Date(since).getTime()) / 3_600_000);
    const duration = hours >= 24 ? `${Math.floor(hours / 24)} gündür`
      : hours >= 1 ? `${Math.floor(hours)} saattir`
      : '1 saatten kısa süredir';
    return `${duration} bekliyor (${formatDate(since, 'dd.MM.yyyy HH:mm', this.#locale)} tarihinden beri)`;
  }

  statCount(group: DigitizationGroup | ''): number {
    const stats = this.stats();
    return group ? stats[group] ?? 0 : stats.total;
  }

  /**
   * Aşama durum metni. Barkodu okunamayan taramada başlık ("QR okunamadı") yeterli; yalnızca sonradan
   * elle eşleştirildiyse bu yazılır, aksi halde boş döner.
   */
  stepStatusText(row: DigitizationTrackingItem, key: DigitizationStageKey): string {
    const status = row.steps[key].status;
    if (key === 'qrRead' && status === 'warning') {
      return row.documentNumber ? 'Elle eşleştirildi' : '';
    }
    return this.stepStatusLabel[status];
  }

  /** Satırın bulunduğu aşama: tabloda genel durumun altında gösterilir. */
  currentStageLabel(row: DigitizationTrackingItem): string {
    const stage = STAGES.find(s => s.key === row.currentStage);
    return stage ? this.stageLabel(row, stage) : '';
  }

  /**
   * Aşama notu. Barkod okunamadığında backend notu ("Barkod okunamadı, elle eşleştirme gerekli") başlık ve
   * durum metniyle aynı şeyi söyler; tekrar olmasın diye gösterilmez.
   */
  stepNote(row: DigitizationTrackingItem, key: DigitizationStageKey): string | null {
    const step = row.steps[key];
    if (key === 'qrRead' && step.status === 'warning') return null;
    return step.note;
  }

  /**
   * Ayrıntıdaki aşama notu: QR okundu ve Evrak takibe aktarıldı aşamalarının notu evrak numarasıdır; numara
   * ayrıntının alt şeridinde (Evrak no) zaten yazdığı için tekrarlanmaz. Yayın aşamasının notu
   * ("Aktarım sırasında" / "Aktarılıyor") durum metniyle aynı şeyi söylediği için gösterilmez.
   */
  detailNote(row: DigitizationTrackingItem, key: DigitizationStageKey): string | null {
    if (key === 'qrRead' || key === 'transferred' || key === 'publishing') return null;
    return this.stepNote(row, key);
  }

  /**
   * Süreç ipucu: "Tarandı: 08.12.2026 14:53". Tamamlanan aşamada durum yazılmaz (ad ve tarih yeter);
   * diğerlerinde durum da eklenir ("Atlas'a aktarıldı: Bekliyor").
   */
  stepTooltip(row: DigitizationTrackingItem, stage: StageDef): string {
    const step = row.steps[stage.key];
    const details: string[] = [];
    if (step.status !== 'completed') {
      const statusText = this.stepStatusText(row, stage.key);
      if (statusText) details.push(statusText);
    }
    if (step.date) details.push(formatDate(step.date, 'dd.MM.yyyy HH:mm', this.#locale));
    const note = this.stepNote(row, stage.key);
    if (note) details.push(note);
    const label = this.stageLabel(row, stage);
    return details.length ? `${label}: ${details.join(' · ')}` : label;
  }

  /** Ayrıntıdaki ilerleme: tamamlanan aşama sayısı (barkod uyarısı ve uygulanmayan aşama da geçilmiş sayılır). */
  progress(row: DigitizationTrackingItem): { done: number; total: number } {
    const done = STAGES.filter(s => ['completed', 'warning', 'skipped'].includes(row.steps[s.key].status)).length;
    return { done, total: STAGES.length };
  }

  /** Aşamanın, tarihi olan bir önceki aşamadan sonra ne kadar sürede gerçekleştiği ("+3 sa 5 dk"); 1 dk altı gösterilmez. */
  elapsedText(row: DigitizationTrackingItem, index: number): string | null {
    const current = row.steps[STAGES[index].key].date;
    if (!current) return null;
    let previous: string | null = null;
    for (let i = index - 1; i >= 0 && !previous; i--) previous = row.steps[STAGES[i].key].date;
    if (!previous) return null;

    const minutes = Math.floor((new Date(current).getTime() - new Date(previous).getTime()) / 60000);
    if (minutes < 1) return null;
    if (minutes < 60) return `+${minutes} dk`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return minutes % 60 ? `+${hours} sa ${minutes % 60} dk` : `+${hours} sa`;
    const days = Math.floor(hours / 24);
    return hours % 24 ? `+${days} gün ${hours % 24} sa` : `+${days} gün`;
  }

  /** Belge sütunundaki ad: tamamı, uzantısız; uzun ad alt satıra kayar (kırpılmaz). */
  displayName(row: DigitizationTrackingItem): string {
    const name = row.documentName?.trim();
    if (!name) return '—';
    return name.replace(/\.[a-z0-9]{1,5}$/i, '') || name;
  }

  /**
   * Tarama hâlâ havuzdaysa (evraka bağlanmamış) Taranmış Evraklar'da açılabilir. Sayfa yalnızca
   * "Gelen Evrak" rolüne açık; diğer kullanıcılarda numara düz metin kalır.
   */
  canOpenInPool(row: DigitizationTrackingItem): boolean {
    return !row.incomingDocumentId && this.canOpenPool;
  }

  /**
   * Barkod okunmuş olsun olmasın havuzdaki tarama Taranmış Evraklar'da açılır. Anahtar depodaki dosya adıdır
   * (documentName özgün addır, havuzdaki adla aynı değildir). Okunan numara da gönderilir; dosya adı
   * eşleşmezse (ya da fileName dönmeyen eski backend'de) tarama numarasıyla bulunur.
   */
  openInPool(row: DigitizationTrackingItem, event?: Event): void {
    event?.stopPropagation();
    if (!this.canOpenInPool(row)) return;
    this.#router.navigate(['/scanneddocument'], {
      queryParams: {
        source: row.source,
        fileName: row.fileName || null,
        qrCode: row.qrCodes[0] || null
      }
    });
  }

  /** Evraka bağlanmış tarama: Evrak Kayıt evrak numarasıyla açılır (Taranmış Evraklar'daki "Kaydet ve aç" ile aynı). */
  openRegistration(row: DigitizationTrackingItem, event?: Event): void {
    event?.stopPropagation();
    if (!row.documentNumber) return;
    this.#incomingDocumentService.setSelectedIncomingDocument(row.documentNumber);
    this.#incomingDocumentService.setIncomingDocumentUpdateType('2');
    this.#router.navigate(['/evrakkayit']);
  }

  /** Bağlanmış evrak no; havuzda bekleyen taramada okunan numaralar gösterilir. */
  numberText(row: DigitizationTrackingItem): string | null {
    return row.documentNumber || (row.qrCodes.length ? row.qrCodes.join(', ') : null);
  }
}
