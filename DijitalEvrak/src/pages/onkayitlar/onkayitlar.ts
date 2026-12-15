import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ViewEncapsulation,
  computed,
  inject,
  signal
} from '@angular/core';
import { httpResource, HttpErrorResponse } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { FlexiToastService } from 'flexi-toast';
import { forkJoin, of } from 'rxjs';
import GenericModel from '../../../components/generic-model/generic-model';
import { IncomingDocumentService, incomingErrorMessage } from '../../services/incomingdocument';
import { isSentToPublish } from '../../models/publishstatus.model';
import { DocumentAssignmentService } from '../../services/documentassignment';
import { Common } from '../../services/common';
import { IncomingDocumentModel } from '../../models/incoming-document/incoming-document.model';
import { UserModel } from '../users/users';
import { RoleService } from '../../services/role-service';
import { UPLOAD_DOCUMENT_ROLES, UploadDocumentModal } from '../../../components/upload-document-modal/upload-document-modal';
import { DocumentUploadFlow } from '../../services/document-upload-flow';
import { DocumentTransaction } from '../../services/documenttransaction';
import {
  buildProcessSteps, processMilestoneKind, ProcessStep, processTypeIcon, processTypeTone,
  sortProcessTransactions
} from '../../models/process-step';

// Ön kayıt: DocumentStatusEnum.OnKayit
const ON_KAYIT_STATUS = 1;

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const PAGE_SIZE_KEY = 'onkayitlar.pageSize';

/** Kayıtlı sayfa boyutu; yoksa ya da okunamazsa 10. */
function readPageSize(): number {
  try {
    const saved = Number(localStorage.getItem(PAGE_SIZE_KEY));
    if (PAGE_SIZE_OPTIONS.includes(saved as typeof PAGE_SIZE_OPTIONS[number])) return saved;
  } catch { /* depolama kapalı */ }
  return PAGE_SIZE_OPTIONS[0];
}

type ListFilter = 'all' | 'mine' | 'today';

/** Numara karşılaştırması için yalnızca harf ve rakam ("2026/123 456" → "2026123456") */
function compactNo(value?: string | null): string {
  return (value ?? '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]/gu, '');
}
type SortColumn = 'qrCode' | 'createdByName' | 'createdDate';

// Listede gösterilen satır: evrak + kaydeden / atanan kullanıcı adları
interface OnKayitRow extends IncomingDocumentModel {
  // Ön kaydı yapan kullanıcı: yalnızca createdUserId (eski kayıtlarda boş olabilir)
  createdById: string | undefined;
  createdByName: string;
  assignedToName: string;
  isScanned: boolean;
}

@Component({
  imports: [
    GenericModel,
    CommonModule,
    FormsModule,
    UploadDocumentModal
  ],
  templateUrl: './onkayitlar.html',
  // Kart iskeleti (st-*) Ayarlar, üst kart / arama / boş durum (sp-*) Destek,
  // istatistik kutuları / tablo / sayfalama (zl-*) Zimmetlerim ekranıyla ortak;
  // okl-* sınıfları bu ekrana özgü. scanlist.css: Süreç popup'ı (zh-, sp-), Gelen Evraklar ile ortak.
  styleUrls: ['../settings/settings.css', '../support/support.css', '../zimmetlerim/zimmetlerim.css', '../scanlist/scanlist.css', './onkayitlar.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class Onkayitlar {
  private readonly incomingDocumentService = inject(IncomingDocumentService);
  private readonly assignmentService = inject(DocumentAssignmentService);
  private readonly toast = inject(FlexiToastService);
  private readonly common = inject(Common);
  private readonly router = inject(Router);
  private readonly roleService = inject(RoleService);
  private readonly uploadFlow = inject(DocumentUploadFlow);
  private readonly transactionService = inject(DocumentTransaction);

  readonly user = computed(() => this.common.user());

  // Belge yükleme yalnızca yetkili rollere açıktır (bkz. UPLOAD_DOCUMENT_ROLES)
  readonly canUploadDocument = computed(() => this.roleService.hasAny(UPLOAD_DOCUMENT_ROLES));

  // Yöneticiler ön kayıt girmediği için "Kaydettiklerim" kutusu onlara gösterilmez
  readonly isManager = computed(() => this.roleService.has('Yönetici'));

  get currentUserId(): string | undefined {
    return this.user()?.id;
  }

  // GUID karşılaştırmaları harf duyarsız (backend kaynağına göre büyük/küçük değişebiliyor)
  isMe(id?: string | null): boolean {
    const me = this.currentUserId;
    return !!id && !!me && id.toLowerCase() === me.toLowerCase();
  }

  // Ön kayıt durumundaki tüm evraklar ve "Ön Kayıtlarım" ayrı ayrı çekilir.
  // Ön Kayıtlarım backend'de createdUserId süzgeciyle daraltılır (oluşturan
  // kullanıcı); arama, tarama süzgeci, sıralama ve sayfalama istemci tarafındadır.
  readonly documents = signal<IncomingDocumentModel[]>([]);
  readonly mineDocuments = signal<IncomingDocumentModel[]>([]);
  readonly loading = signal(false);

  // Belge numarası kopyalanan satır; ikon kısa süreliğine "check" olur
  readonly copiedId = signal<string | null>(null);
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Belge numarasının solundaki ikona tıklanınca numara panoya kopyalanır ve
   * metin, fareyle seçilmiş gibi vurgulanır. Pano API'si yoksa (http, eski
   * tarayıcı) seçili metin üzerinden execCommand('copy') ile kopyalanır.
   */
  copyDocNo(item: OnKayitRow, event: MouseEvent): void {
    const text = (item.qrCode ?? '').trim();
    if (!text) return;

    // Numarayı görsel olarak seç
    const host = event.currentTarget as HTMLElement | null;
    const numberEl = host?.parentElement?.querySelector('.zl-doc-no');
    if (numberEl) {
      const range = document.createRange();
      range.selectNodeContents(numberEl);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }

    const markCopied = () => {
      this.copiedId.set(item.id ?? null);
      clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => this.copiedId.set(null), 1500);
    };

    const fallbackCopy = () => {
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      if (ok) markCopied();
      else this.toast.showToast('Hata', 'Belge numarası kopyalanamadı.', 'error');
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(markCopied).catch(fallbackCopy);
    } else {
      fallbackCopy();
    }
  }

  // "Kaydeden" ve "Atanan" sütunları için kullanıcı id -> kullanıcı eşlemesi.
  // Users/GetAll id'leri büyük harfli GUID, evraktaki createdUserId / currentAssignmentUserId
  // küçük harfli döndüğünden anahtarlar küçük harfe indirgenir.
  readonly usersResult = httpResource<UserModel[]>(() => 'api/Users/GetAll?onlyWithRoles=true');
  readonly userMap = computed(() => {
    const map: Record<string, UserModel> = {};
    for (const u of this.usersResult.value() ?? []) {
      if (u.id) map[u.id.toLowerCase()] = u;
    }
    return map;
  });

  private findUser(id?: string | null): UserModel | undefined {
    return id ? this.userMap()[id.toLowerCase()] : undefined;
  }

  readonly rows = computed<OnKayitRow[]>(() => this.toRows(this.documents()));
  readonly mineRows = computed<OnKayitRow[]>(() => this.toRows(this.mineDocuments()));

  private toRows(docs: IncomingDocumentModel[]): OnKayitRow[] {
    const fullName = (id?: string | null) => {
      const u = this.findUser(id);
      return u ? `${u.name} ${u.surname}`.trim() : '';
    };

    return docs.map(doc => {
      const createdById = doc.createdUserId ?? undefined;
      return {
        ...doc,
        createdById,
        createdByName: fullName(createdById) || '-',
        assignedToName: fullName(doc.currentAssignmentUserId) || '',
        isScanned: !!doc.documentName
      };
    });
  }

  // Sayfa Bugün Gelenler seçili olarak açılır
  readonly listFilter = signal<ListFilter>('today');
  readonly searchQuery = signal('');
  readonly sortColumn = signal<SortColumn | null>(null);
  readonly sortDirection = signal<'asc' | 'desc'>('asc');

  /** Aramaya uyan satır: metin içinde geçer (LIKE %…%); belge / orijinal no'da "/", boşluk, tire yok sayılır */
  readonly #searchMatcher = computed(() => {
    const query = this.searchQuery().trim().toLocaleLowerCase('tr');
    if (!query) return null;
    const compactQuery = compactNo(query);
    const has = (value?: string | null) => (value ?? '').toLocaleLowerCase('tr').includes(query);
    const hasNo = (value?: string | null) => has(value) || (!!compactQuery && compactNo(value).includes(compactQuery));
    return (row: OnKayitRow) => hasNo(row.qrCode) || hasNo(row.orginalNo) || has(row.createdByName);
  });

  /** Seçili kutuda sonuç yokken tüm ön kayıtlarda aramaya uyan sayı (boş listede "Tümünde ara" için) */
  readonly matchesInAll = computed(() => {
    const match = this.#searchMatcher();
    return match ? this.rows().filter(match).length : 0;
  });

  readonly filteredRows = computed(() => {
    const filter = this.listFilter();
    const match = this.#searchMatcher();
    const column = this.sortColumn();
    const direction = this.sortDirection();

    // Ön Kayıtlarım sunucudan süzülmüş ayrı listeden gelir; diğerleri tüm liste üzerinden
    const source = filter === 'mine' ? this.mineRows() : this.rows();

    const filtered = source
      .filter(row => {
        switch (filter) {
          case 'today': return this.isToday(row.createdDate);
          default: return true;
        }
      })
      .filter(row => !match || match(row));

    if (!column) return filtered;

    const factor = direction === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (column === 'createdDate') {
        const aTime = a.createdDate ? new Date(a.createdDate).getTime() : 0;
        const bTime = b.createdDate ? new Date(b.createdDate).getTime() : 0;
        return (aTime - bTime) * factor;
      }
      return (a[column] ?? '').localeCompare(b[column] ?? '', 'tr') * factor;
    });
  });


  readonly totalCount = computed(() => this.rows().length);
  readonly mineCount = computed(() => this.mineRows().length);
  readonly todayCount = computed(() => this.rows().filter(r => this.isToday(r.createdDate)).length);

  // Bugün Gelenler: ön kaydı bugünün (yerel saat) tarihinde oluşturulan evraklar
  private isToday(value?: string | Date | null): boolean {
    if (!value) return false;
    const date = new Date(value);
    return !isNaN(date.getTime()) && date.toDateString() === new Date().toDateString();
  }

  // Arama (belge no, orijinal no, kaydeden) her zaman tüm ön kayıtlarda yapılır: yazmaya başlanınca kutu Tümü'ne
  // geçer, arama temizlenince önceki kutuya döner. Arama sürerken başka kutu seçilirse o seçim korunur.
  #filterBeforeSearch: ListFilter | null = null;

  setListFilter(filter: ListFilter): void {
    this.listFilter.set(filter);
    this.#filterBeforeSearch = null;
    this.currentPage.set(1);
  }

  setSearchQuery(query: string): void {
    const searching = !!query.trim();
    const wasSearching = !!this.searchQuery().trim();
    this.searchQuery.set(query);
    if (searching && !wasSearching && this.listFilter() !== 'all') {
      this.#filterBeforeSearch = this.listFilter();
      this.listFilter.set('all');
    } else if (!searching && this.#filterBeforeSearch) {
      this.listFilter.set(this.#filterBeforeSearch);
      this.#filterBeforeSearch = null;
    }
    this.currentPage.set(1);
  }

  toggleSort(column: SortColumn): void {
    if (this.sortColumn() === column) {
      this.sortDirection.set(this.sortDirection() === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortColumn.set(column);
      this.sortDirection.set('asc');
    }
    this.currentPage.set(1);
  }

  sortIcon(column: SortColumn): string {
    if (this.sortColumn() !== column) return 'unfold_more';
    return this.sortDirection() === 'asc' ? 'arrow_upward' : 'arrow_downward';
  }

  // Sayfalama: varsayılan 10; kullanıcı artırabilir, seçim bu tarayıcıda hatırlanır
  readonly pageSizeOptions = PAGE_SIZE_OPTIONS;
  readonly pageSize = signal<number>(readPageSize());
  readonly currentPage = signal(1);

  setPageSize(value: number | string): void {
    const size = Number(value);
    if (!PAGE_SIZE_OPTIONS.includes(size as typeof PAGE_SIZE_OPTIONS[number])) return;
    this.pageSize.set(size);
    this.currentPage.set(1);
    try { localStorage.setItem(PAGE_SIZE_KEY, String(size)); } catch { /* depolama kapalı: yalnızca bu oturum */ }
  }

  readonly totalPages = computed(() =>
    Math.max(1, Math.ceil(this.filteredRows().length / this.pageSize())));

  readonly pagedRows = computed(() => {
    const page = Math.min(this.currentPage(), this.totalPages());
    const start = (page - 1) * this.pageSize();
    return this.filteredRows().slice(start, start + this.pageSize());
  });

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
    this.filteredRows().length === 0 ? 0 : (Math.min(this.currentPage(), this.totalPages()) - 1) * this.pageSize() + 1);

  readonly pageRangeEnd = computed(() =>
    Math.min(Math.min(this.currentPage(), this.totalPages()) * this.pageSize(), this.filteredRows().length));

  goToPage(page: number): void {
    const clamped = Math.min(Math.max(page, 1), this.totalPages());
    if (clamped === this.currentPage()) return;
    this.currentPage.set(clamped);
  }

  // Liste 20 sn'de bir sessizce yenilenir (tablo yerinde kalır, sayfa korunur);
  // yenileme sürerken seçili kutu "yükleniyor" görünümüne geçer. İstek çok hızlı
  // dönse de görünüm en az refreshMinMs kadar kalır ki fark edilsin.
  private readonly autoRefreshMs = 20000;
  private readonly refreshMinMs = 1200;
  private refreshing = false;
  readonly refreshingActive = signal(false);
  /** Listenin sunucudan son başarıyla çekildiği an (başlığın sağında gösterilir) */
  readonly lastLoadedAt = signal<Date | null>(null);
  private refreshEndTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.loadDocuments();

    const timer = setInterval(() => this.loadDocuments(true), this.autoRefreshMs);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(this.refreshEndTimer);
    });
  }

  private endRefresh(startedAt: number): void {
    this.refreshing = false;
    clearTimeout(this.refreshEndTimer);
    const remaining = Math.max(0, this.refreshMinMs - (Date.now() - startedAt));
    this.refreshEndTimer = setTimeout(() => this.refreshingActive.set(false), remaining);
  }

  loadDocuments(silent = false): void {
    if (silent && (this.refreshing || this.loading())) return;
    this.refreshing = true;
    const startedAt = Date.now();
    clearTimeout(this.refreshEndTimer);
    this.refreshingActive.set(true);
    if (!silent) {
      this.loading.set(true);
      this.currentPage.set(1);
    }

    const createdUserId = this.currentUserId;
    const all$ = this.incomingDocumentService.getIncomingDocumentsByStatusCode(ON_KAYIT_STATUS);
    const mine$ = createdUserId && !this.isManager()
      ? this.incomingDocumentService.getIncomingDocumentsByStatusCode(ON_KAYIT_STATUS, { createdUserId })
      : of<IncomingDocumentModel[]>([]);

    forkJoin({ all: all$, mine: mine$ }).subscribe({
      next: ({ all, mine }) => {
        this.documents.set(all ?? []);
        this.lastLoadedAt.set(new Date());
        this.mineDocuments.set(mine ?? []);
        this.loading.set(false);
        this.endRefresh(startedAt);
      },
      error: () => {
        this.endRefresh(startedAt);
        // Arka plan yenilemesi hatasında mevcut liste korunur, uyarı gösterilmez
        if (silent) return;
        this.documents.set([]);
        this.mineDocuments.set([]);
        this.loading.set(false);
        this.toast.showToast('Hata', 'Ön kayıt evrakları yüklenemedi.', 'error');
      }
    });
  }

  // Evrak Kayıt: Gelen Evraklar ekranındaki "İşleme Al" ile aynı akış. Evrak
  // giriş yapan kullanıcıya atanır, ardından Evrak Kayıt ekranı açılır.
  // Başka bir personele atanmış evrak için buton kapalıdır.
  isAssignedToOther(row: OnKayitRow): boolean {
    return !!row.currentAssignmentUserId && !this.isMe(row.currentAssignmentUserId);
  }

  evrakKayitTitle(row: OnKayitRow): string {
    if (!row.isScanned) return 'Belge henüz taranmadı';
    if (this.isAssignedToOther(row)) return `${row.assignedToName || 'Başka bir personel'} üzerinde işlemde`;
    return this.isMe(row.currentAssignmentUserId) ? 'İşleme Devam Et' : 'İşleme Al';
  }

  goToEvrakKayit(row: OnKayitRow): void {
    if (!row.id || !row.isScanned || this.isAssignedToOther(row)) return;
    this.assignAndOpen(row.id);
  }

  // Evrak giriş yapan kullanıcıya atanır, ardından Evrak Kayıt ekranı açılır
  private assignAndOpen(documentId: string, onError?: () => void): void {
    const currentUserId = this.currentUserId;
    if (!currentUserId) {
      this.toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      onError?.();
      return;
    }

    this.assignmentService.createAssignment({ documentId, userId: currentUserId }).subscribe({
      next: () => {
        this.incomingDocumentService.setSelectedIncomingDocument(documentId);
        this.incomingDocumentService.setIncomingDocumentUpdateType('1');
        this.router.navigate(['/evrakkayit']);
      },
      error: () => {
        this.toast.showToast('Hata', 'Atama oluşturulamadı', 'error');
        onError?.();
      }
    });
  }

  // ---- Ön kaydı silme (POST DeletePreRegistration) ----
  // Hatalı girilen ön kayıt, onaydan sonra silinir. Yönetici her kaydı, diğerleri yalnızca
  // kendi kaydını siler. Taranmış belgesi / dosyası olan, kaydedenden başkasının işleme aldığı
  // ya da yayına gönderilmiş evrak silinmez. Zimmet talebi gibi listede görünmeyen kuralları
  // backend denetler ve nedenini Message ile döner. Silinince Atlas numarası serbest kalır;
  // aynı kağıt aynı etiketle yeniden ön kayda alınabilir.
  readonly deletingId = signal<string | null>(null);
  // Silme modu kapalıyken sil düğmeleri ve sütunu hiç görünmez (yanlışlıkla silmeye karşı)
  readonly deleteMode = signal(false);

  canDelete(row: OnKayitRow): boolean {
    if (!row.id || row.isScanned || isSentToPublish(row)) return false;
    // İşleme alınmışsa yalnızca kaydedenin üzerinde olabilir (backend kuralıyla aynı)
    const assignee = row.currentAssignmentUserId;
    if (assignee && assignee.toLowerCase() !== (row.createdById ?? '').toLowerCase()) return false;
    return this.isManager() || this.isMe(row.createdById);
  }

  deleteTitle(row: OnKayitRow): string {
    return `Ön kaydı sil: ${row.qrCode || ''}`.trim();
  }

  deleteRow(row: OnKayitRow): void {
    const id = row.id;
    if (!id || !this.canDelete(row) || this.deletingId()) return;
    const no = row.qrCode ? `"${row.qrCode}" numaralı ön kayıt` : 'Bu ön kayıt';
    this.toast.showSwal('Ön Kaydı Sil', `${no} silinsin mi? Bu işlem geri alınamaz.`, 'Sil', () => {
      this.deletingId.set(id);
      this.incomingDocumentService.deletePreRegistration(id).subscribe({
        next: res => {
          this.deletingId.set(null);
          // Liste yenilenene kadar satır hemen kalkar
          this.documents.update(list => list.filter(d => d.id !== id));
          this.mineDocuments.update(list => list.filter(d => d.id !== id));
          this.toast.showToast('Silindi', res?.message || 'Ön kayıt silindi.', 'success');
          this.loadDocuments(true);
        },
        error: (err: HttpErrorResponse) => {
          this.deletingId.set(null);
          const fallback = err?.status === 404 || err?.status === 405
            ? 'Sunucuda ön kayıt silme özelliği henüz yok.'
            : err?.status === 401 || err?.status === 403
              ? 'Bu ön kaydı silme yetkiniz yok.'
              : 'Ön kayıt silinemedi.';
          this.toast.showToast('Silinemedi', incomingErrorMessage(err, fallback), 'error');
        }
      });
    });
  }

  // ---- Belge Yükle penceresi ----
  // Henüz taranmamış evrağa tarayıcı hattı dışında dosya yüklenir; akış evrağı
  // Kayıt Tamamlandı yapıp zimmeti yükleyene devreder (DocumentUploadFlow),
  // ardından normal "İşleme Al" akışıyla Evrak Kayıt ekranına geçilir.
  // Pencere için sunucudan gelen ham evrak tutulur.
  readonly uploadDoc = signal<IncomingDocumentModel | null>(null);
  readonly uploadLoading = signal(false);

  canOfferUpload(row: OnKayitRow): boolean {
    return this.canUploadDocument() && !row.isScanned && !this.isAssignedToOther(row);
  }

  openUpload(row: OnKayitRow): void {
    if (!this.canOfferUpload(row)) return;
    const source = this.documents().find(d => d.id === row.id)
      ?? this.mineDocuments().find(d => d.id === row.id);
    if (!source) {
      this.toast.showToast('Hata', 'Evrak bilgisi bulunamadı', 'error');
      return;
    }
    this.uploadDoc.set(source);
  }

  closeUpload(): void {
    if (this.uploadLoading()) return;
    this.uploadDoc.set(null);
  }

  confirmUpload(file: File): void {
    const source = this.uploadDoc();
    if (!source?.id || this.uploadLoading()) return;

    const documentId = source.id;
    const userId = this.currentUserId;
    if (!userId) {
      this.toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return;
    }

    this.uploadLoading.set(true);
    this.uploadFlow.run(documentId, file, userId).subscribe({
      next: (result) => {
        // Evrak artık Ön Kayıt durumunda değil; listelerden düşürülür
        const drop = (list: IncomingDocumentModel[]) => list.filter(d => d.id !== documentId);
        this.documents.update(drop);
        this.mineDocuments.update(drop);

        if (result.transferFailed) {
          this.toast.showToast(
            'Zimmet devri yapılamadı',
            'Belge yüklendi ve evrak kaydı oluşturuldu ancak zimmet devredilemedi. Zimmet ekranından devir yapabilirsiniz.',
            'warning'
          );
        } else {
          this.toast.showToast('Başarılı', 'Belge yüklendi, evrak kaydı oluşturuldu ve zimmet üzerinize geçti.', 'success');
        }

        this.assignAndOpen(documentId, () => this.uploadLoading.set(false));
      },
      error: () => {
        this.uploadLoading.set(false);
        this.toast.showToast('Hata', 'Belge yüklenemedi ya da evrak kaydı güncellenemedi.', 'error');
      }
    });
  }

  // ---- Süreç popup'ı ----
  // Gelen Evraklar listesindeki popup'ın aynısı; adım gruplama, ikon ve renk kuralları
  // Süreçler sayfasıyla ortaktır (models/process-step.ts).
  readonly processVisible = signal(false);
  readonly processLoading = signal(false);
  readonly processFailed = signal(false);
  readonly processDoc = signal<OnKayitRow | null>(null);
  readonly processSteps = signal<ProcessStep[]>([]);
  readonly processTypeIcon = processTypeIcon;
  readonly processTypeTone = processTypeTone;
  readonly processMilestoneKind = processMilestoneKind;

  openProcess(item: OnKayitRow): void {
    if (!item.id) return;
    this.processDoc.set(item);
    this.processSteps.set([]);
    this.processFailed.set(false);
    this.processVisible.set(true);
    this.processLoading.set(true);

    this.transactionService.getTransactionsByDocumentId(item.id).subscribe({
      next: (res) => {
        this.processSteps.set(buildProcessSteps(sortProcessTransactions(res)));
        this.processLoading.set(false);
      },
      error: (err) => {
        console.error('Süreç bilgileri alınamadı:', err);
        this.processFailed.set(true);
        this.processLoading.set(false);
      }
    });
  }

  closeProcess(): void {
    this.processVisible.set(false);
  }

  openProcessPage(): void {
    const id = this.processDoc()?.id;
    this.closeProcess();
    this.goToProcess(id);
  }

  // Kişi adının yanında "(Birim kısa adı / Unvan)". Süreç kayıtları kişi Id'si taşımadığından
  // ad soyaddan eşlenir; aynı ada sahip birden fazla kullanıcı varsa bilgi gösterilmez.
  private readonly userMetaByName = computed(() => {
    const map: Record<string, string | null> = {};
    for (const u of this.usersResult.value() ?? []) {
      const key = this.nameKey(`${u.name ?? ''} ${u.surname ?? ''}`);
      if (!key) continue;
      const short = u.departmentShortName?.trim() || u.departmentName?.trim();
      const meta = [short, u.titleName?.trim()].filter(Boolean).join(' / ') || null;
      map[key] = key in map ? null : meta;
    }
    return map;
  });

  private nameKey(name?: string | null): string {
    return (name ?? '').trim().replace(/s+/g, ' ').toLocaleLowerCase('tr');
  }

  personMetaByName(name?: string | null): string | null {
    const key = this.nameKey(name);
    return key ? this.userMetaByName()[key] ?? null : null;
  }

  goToProcess(id?: string): void {
    if (!id) return;
    this.incomingDocumentService.setSelectedIncomingDocument(id);
    this.router.navigate(['/surecler']);
  }

  goToZimmet(id?: string): void {
    if (!id) return;
    this.incomingDocumentService.setZimmetIncomingDocument(id);
    this.router.navigate(['/zimmet']);
  }
}
