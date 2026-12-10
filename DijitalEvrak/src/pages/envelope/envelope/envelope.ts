import { idKey } from '../../../models/ids';
import { HttpClient, httpResource } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, HostListener, inject, signal, ViewEncapsulation } from '@angular/core';
import { Router } from '@angular/router';
import { FlexiToastService } from 'flexi-toast';
import { FormsModule } from '@angular/forms';
import GenericModel from '../../../../components/generic-model/generic-model';
import { CommonModule } from '@angular/common';
import { EnvelopeModel, EnvelopeStatus, EnvelopeStatusLabels, envelopeTargetName, isEnvelopeClosed } from '../../../models/envelope.model';
import { ZimmetStateService } from '../../../services/zimmet-state-service';
import { EnvelopeService } from '../../../services/envelope';
import { Common } from '../../../services/common';
import { RoleService } from '../../../services/role-service';
import { Department, DepartmentModel } from '../../../services/department';
import { EnvelopeDocumentService } from '../../../services/envelopedocument';
import { OutgoingDocumentShipmentService } from '../../../services/outgoingdocumentshipment';
import { CargoCompanyLabels, OutgoingDocumentShipmentItemModel, OutgoingDocumentShipmentModel, ShipmentStatusLabels } from '../../../models/shipment.model';
import { firstValueFrom } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';
import { DepartmentScopeService } from '../../../services/department-scope';

// Kimlik eşlemeleri harf duyarsız (Guid) ve sayı / metin farkı gözetmez (birim)
const key = (id: string | number) => idKey(id)!;

const PAGE_SIZE = 10;
// Sayfalamada aynı anda gösterilen sayfa numarası düğmesi
const PAGE_WINDOW = 5;
// Gideceği Yer hücresinde gösterilen en fazla karakter
const CELL_TEXT_LIMIT = 40;

type SortKey = 'created' | 'no' | 'from' | 'to' | 'count' | 'status';
type SortDir = 'asc' | 'desc';
type DatePresetKey = 'today' | 'week' | 'month' | 'year';

const DATE_PRESETS: readonly { key: DatePresetKey; label: string }[] = [
  { key: 'today', label: 'Bugün' },
  { key: 'week', label: 'Son 7 gün' },
  { key: 'month', label: 'Son 30 gün' },
  { key: 'year', label: 'Bu yıl' }
];

// Durum sütununun sırası zarfın akışına göre: Yeni Kayıt, Zimmet Devri, Evrak Birimde, Kargoya Verildi, Teslim Edildi
const STATUS_RANK: Record<number, number> = {
  [EnvelopeStatus.Yeni]: 0,
  [EnvelopeStatus.ZimmetDevri]: 1,
  [EnvelopeStatus.EvrakBirimde]: 2,
  [EnvelopeStatus.KargoyaVerildi]: 3,
  [EnvelopeStatus.TeslimEdildi]: 4
};

// Durum etiketi Gelen Evraklar'daki gibi nötr zemin + renkli nokta; nokta rengi bu tonla seçilir
const STATUS_TONE: Record<number, string> = {
  [EnvelopeStatus.Yeni]: 'new',
  [EnvelopeStatus.ZimmetDevri]: 'move',
  [EnvelopeStatus.EvrakBirimde]: 'wait',
  [EnvelopeStatus.KargoyaVerildi]: 'ship',
  [EnvelopeStatus.TeslimEdildi]: 'ok'
};

// <input type="date"> değeri: yerel saatle yyyy-MM-dd
function toDateInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

type EnvelopeRow = EnvelopeModel & {
  departmentName: string;
  departmentTitle: string;
  targetName: string;
  statusLabel: string;
};

/** Satır işlemi: satırdaki düğme, satıra tıklama ve satır menüsü aynı tanımı kullanır */
type RowAction = {
  key: 'detail' | 'shipment' | 'delivered' | 'deliver' | 'receive';
  label: string;
  icon: string;
};

/** Zarflar: görünüm Gelen / Giden Evraklar (documentlist) listesiyle ortak — üst kart, listeye
 *  yapışık arama/süzgeç şeridi, sade tablo (dl-), sayfalama; ikincil işlemler satır menüsünde. */
@Component({
  imports: [
    GenericModel,
    FormsModule,
    CommonModule
  ],
  templateUrl: './envelope.html',
  // settings/support/zimmetlerim.css: üst kart (sp-hero, zl-hero); scanlist-queue.css: araç çubuğu,
  // süzgeç alanları (sq-); documentlist.css: tablo, kriterler paneli, sayfalama, menü (dl-).
  styleUrls: [
    '../../settings/settings.css',
    '../../support/support.css',
    '../../zimmetlerim/zimmetlerim.css',
    '../../scanlist/scanlist-queue.css',
    '../../documentlist/documentlist.css',
    './envelope.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class Envelopes {
  readonly #common = inject(Common);
  readonly #roleService = inject(RoleService);
  // Yönetici ve Giden Evrak rolündeki kullanıcılar hiçbir filtre göndermez
  // (tüm zarfları görür); diğer kullanıcılar birim süzgeciyle sınırlanır, böylece
  // birimdeki herkesin oluşturduğu zarfları görür (sadece kendi oluşturduklarını değil).
  // Birim sorumlusu genel müdürlüğün tamamını görür (DepartmentScopeService).
  readonly #seesAll = this.#roleService.hasAny(['Yönetici', 'Giden Evrak']);
  /** undefined: süzgeç henüz hesaplanıyor (istek atılmaz) */
  readonly #unitFilter = toSignal(inject(DepartmentScopeService).unitFilter$());
  readonly result = httpResource<EnvelopeModel[]>(() => {
    if (this.#seesAll) return "api/Envelopes/GetAll";
    const f = this.#unitFilter();
    if (f === undefined) return undefined;
    return f
      ? `api/Envelopes/GetAll?departmentId=${encodeURIComponent(f.departmentId)}${f.includeSubDepartments ? '&includeSubDepartments=true' : ''}`
      : "api/Envelopes/GetAll";
  });
  readonly #departmentService = inject(Department);
  readonly departments = signal<DepartmentModel[]>([]);

  // "Ekleyen" sütunu: hücrede birimin kısa adı (yoksa tam adı), title'da tam adı
  readonly departmentNameMap = computed(() => {
    const map: Record<string, string> = {};
    for (const d of this.departments()) map[key(d.id)] = d.name;
    return map;
  });
  readonly departmentShortNameMap = computed(() => {
    const map: Record<string, string> = {};
    for (const d of this.departments()) map[key(d.id)] = d.shortName?.trim() || d.name;
    return map;
  });

  // Şablonda enum değerleriyle karşılaştırma yapabilmek için dışa açılıyor.
  readonly EnvelopeStatus = EnvelopeStatus;
  readonly statusTone: Record<number, string> = STATUS_TONE;

  readonly data = computed<EnvelopeRow[]>(() => {
    const deptMap = this.departmentNameMap();
    const deptShortMap = this.departmentShortNameMap();
    const departments = this.departments();
    return (this.result.value() ?? []).map(e => ({
      ...e,
      departmentName: (e.departmentId && deptShortMap[key(e.departmentId)]) || '',
      departmentTitle: (e.departmentId && deptMap[key(e.departmentId)]) || '',
      // "Gideceği Yer": kurum içi birim, yabancı misyon ya da dış kurum adı
      targetName: envelopeTargetName(e, departments) || '',
      statusLabel: (e.status != null && EnvelopeStatusLabels[e.status]) || ''
    }));
  });
  readonly loading = computed(() => this.result.isLoading());
  readonly loadFailed = computed(() => !!this.result.error());
  readonly isBirimEvrakSorumlusu = computed(() => this.#roleService.hasBirimEvrakRole());
  // Giden Evrak rolündeki kullanıcılar tüm birimlerin zarflarını görebildiği için,
  // kendi biriminin kaydetmediği bir zarfta "Zarfı Teslim Et" yerine "Teslim Al"
  // işlemi gösteriliyor.
  readonly isGidenEvrakUser = computed(() => this.#roleService.has('Giden Evrak'));
  readonly ownDepartmentId = computed(() => this.#common.user()?.departmentId);
  readonly #toast = inject(FlexiToastService);
  readonly #http = inject(HttpClient);
  readonly #envelopeService = inject(EnvelopeService);
  readonly #envelopeDocumentService = inject(EnvelopeDocumentService);
  readonly #shipmentService = inject(OutgoingDocumentShipmentService);

  // Gideceği Yer hücresinde CELL_TEXT_LIMIT karakterden sonrası "…"; tamamı title'da
  clip(text: string | null | undefined): string {
    const value = (text ?? '').trim();
    return value.length > CELL_TEXT_LIMIT ? value.slice(0, CELL_TEXT_LIMIT).trimEnd() + '…' : value;
  }

  // Gideceği yerin tam adı; alıcı birim / kişi girildiyse alt satırda
  targetTitle(row: EnvelopeRow): string {
    return [row.targetName, row.unitName?.trim()].filter(Boolean).join('\n');
  }

  // ---- Satır işlemleri ----
  // Ana işlem (satırdaki düğme ve satıra tıklama): açık zarfta detay, kargodaki zarfta kargo bilgisi,
  // teslim edilmiş zarfta Teslim Bilgisi (Birim Evrak Sorumlusu hariç).
  mainAction(row: EnvelopeRow): RowAction | null {
    if (row.status === EnvelopeStatus.KargoyaVerildi) {
      return { key: 'shipment', label: 'Kargo Bilgisi', icon: 'local_shipping' };
    }
    if (!isEnvelopeClosed(row.status)) {
      return { key: 'detail', label: 'Zarf Detayı', icon: 'expand_circle_right' };
    }
    if (row.status === EnvelopeStatus.TeslimEdildi && !this.isBirimEvrakSorumlusu() && row.documentCount > 0) {
      return { key: 'delivered', label: 'Teslim Bilgisi', icon: 'fact_check' };
    }
    return null;
  }

  // Zimmet işlemi (satır menüsünde): evraklı ve henüz çıkmamış zarflarda; Birim Evrak Sorumlusu göremez.
  zimmetAction(row: EnvelopeRow): RowAction | null {
    if (this.isBirimEvrakSorumlusu() || !(row.documentCount > 0) || isEnvelopeClosed(row.status)) return null;
    // Zarf Giden Evrak birimine alınmış; sıradaki adım dış kuruma teslim.
    if (row.status === EnvelopeStatus.EvrakBirimde) return { key: 'deliver', label: 'Teslim Et', icon: 'local_shipping' };
    if (this.isGidenEvrakUser() && row.departmentId !== this.ownDepartmentId()) {
      return { key: 'receive', label: 'Teslim Al', icon: 'approval_delegation' };
    }
    return { key: 'deliver', label: 'Zarfı Teslim Et', icon: 'hand_package' };
  }

  // Yalnızca henüz işlem görmemiş (Yeni Kayıt) zarf silinebilir.
  canDelete(row: EnvelopeRow): boolean {
    return row.status === EnvelopeStatus.Yeni;
  }

  hasMenu(row: EnvelopeRow): boolean {
    return !!this.zimmetAction(row) || this.canDelete(row);
  }

  runAction(row: EnvelopeRow, action: RowAction | null): void {
    switch (action?.key) {
      case 'detail': this.goToDetail(row.id); break;
      case 'shipment': this.openShipmentInfo(row); break;
      case 'delivered': this.goToGidenZimmet(row.id); break;
      case 'deliver': this.goToZimmetScan(row.envelopeNo, 'external'); break;
      case 'receive': this.goToZimmetScan(row.envelopeNo, 'self'); break;
    }
  }

  // ---- Süzgeçler ----
  readonly search = signal('');
  readonly statusFilter = signal<number | null>(null);
  readonly departmentFilter = signal<string | null>(null);
  // Gideceği Yer: hedef adında ya da alıcı birim / kişide geçen metin (büyük/küçük harf duyarsız)
  readonly toFilter = signal('');
  readonly dateFrom = signal('');
  readonly dateTo = signal('');
  readonly page = signal(1);
  readonly filtersOpen = signal(false);
  readonly datePresets = DATE_PRESETS;
  readonly statusOptions = Object.entries(EnvelopeStatusLabels)
    .map(([value, label]) => ({ value: Number(value), label }))
    .sort((a, b) => (STATUS_RANK[a.value] ?? 9) - (STATUS_RANK[b.value] ?? 9));

  // Ekleyen: listedeki zarfların birimleri (kısa adla, hücredeki gibi)
  readonly departmentOptions = computed(() => {
    const seen = new Map<string, string>();
    for (const r of this.data()) {
      if (r.departmentId && r.departmentName) seen.set(key(r.departmentId), r.departmentName);
    }
    return [...seen].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, 'tr'));
  });

  readonly filteredRows = computed(() => {
    const terms = this.search().trim().toLocaleLowerCase('tr').split(/\s+/).filter(Boolean);
    const status = this.statusFilter();
    const department = this.departmentFilter();
    const toTerm = this.toFilter().trim().toLocaleLowerCase('tr');
    const from = this.dateFrom() ? new Date(this.dateFrom() + 'T00:00:00').getTime() : null;
    const to = this.dateTo() ? new Date(this.dateTo() + 'T23:59:59').getTime() : null;

    const rows = this.data().filter(e => {
      if (status != null && e.status !== status) return false;
      if (department && (!e.departmentId || key(e.departmentId) !== department)) return false;
      if (toTerm && !(e.targetName + ' ' + (e.unitName ?? '')).toLocaleLowerCase('tr').includes(toTerm)) return false;
      if (from != null || to != null) {
        const t = e.createdDate ? new Date(e.createdDate).getTime() : NaN;
        if (isNaN(t)) return false;
        if (from != null && t < from) return false;
        if (to != null && t > to) return false;
      }
      if (terms.length) {
        // Her kelime zarfın herhangi bir alanında geçmeli
        const haystack = [
          e.envelopeNo, e.departmentName, e.departmentTitle, e.targetName, e.unitName, e.address, e.statusLabel
        ].filter(Boolean).join(' ').toLocaleLowerCase('tr');
        if (!terms.every(t => haystack.includes(t))) return false;
      }
      return true;
    });
    return this.sortRows(rows, this.sortKey(), this.sortDir());
  });

  // Kriterler panelindeki grup başlıklarında görünen seçim sayıları
  readonly groupCounts = computed(() => ({
    envelope: this.statusFilter() != null ? 1 : 0,
    routing: (this.departmentFilter() ? 1 : 0) + (this.toFilter().trim() ? 1 : 0),
    date: this.dateFrom() || this.dateTo() ? 1 : 0
  }));
  readonly selectFilterCount = computed(() => {
    const c = this.groupCounts();
    return c.envelope + c.routing + c.date;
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
    this.statusFilter.set(null);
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
    if (this.hasActiveFilters()) return { title: 'Kriterlere uyan zarf yok', desc: 'Arama metnini ya da kriterleri değiştirip yeniden deneyin.' };
    return { title: 'Zarf yok', desc: 'Oluşturulan zarflar burada görünür.' };
  });

  // ---- Sıralama ----
  // Sütun başlığına tıklanınca o sütuna göre, tekrar tıklanınca ters yönde. Varsayılan: kayıt
  // tarihine göre en yeni üstte. Boş değerli zarflar yön ne olursa olsun en sona kalır.
  readonly sortKey = signal<SortKey>('created');
  readonly sortDir = signal<SortDir>('desc');

  private sortRows(rows: EnvelopeRow[], k: SortKey, dir: SortDir): EnvelopeRow[] {
    const created = (e: EnvelopeRow) => new Date(e.createdDate ?? 0).getTime() || 0;
    const text = (a: string, b: string) => a.localeCompare(b, 'tr', { numeric: true, sensitivity: 'base' });
    const sign = dir === 'asc' ? 1 : -1;
    const statusRank = (e: EnvelopeRow) => e.status != null ? (STATUS_RANK[e.status] ?? 9) : 9;

    const spec: Record<SortKey, { empty: (e: EnvelopeRow) => boolean; cmp: (a: EnvelopeRow, b: EnvelopeRow) => number }> = {
      created: { empty: e => !e.createdDate, cmp: (a, b) => created(a) - created(b) },
      no: { empty: e => !e.envelopeNo, cmp: (a, b) => text(a.envelopeNo, b.envelopeNo) },
      from: { empty: e => !e.departmentName, cmp: (a, b) => text(a.departmentName, b.departmentName) },
      to: { empty: e => !e.targetName, cmp: (a, b) => text(a.targetName, b.targetName) },
      count: { empty: () => false, cmp: (a, b) => (a.documentCount ?? 0) - (b.documentCount ?? 0) },
      status: { empty: e => e.status == null, cmp: (a, b) => statusRank(a) - statusRank(b) }
    };
    const { empty, cmp } = spec[k];

    return [...rows].sort((a, b) => {
      const ea = empty(a), eb = empty(b);
      if (ea !== eb) return ea ? 1 : -1;
      // Eşitlikte en yeni kayıt üstte
      return (ea ? 0 : sign * cmp(a, b)) || created(b) - created(a);
    });
  }

  // Tarih ve evrak sayısı ilk tıklamada büyükten küçüğe, diğer sütunlar doğal sırada (asc) başlar
  sortByColumn(k: SortKey): void {
    if (this.sortKey() === k) {
      this.sortDir.update(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortKey.set(k);
      this.sortDir.set(k === 'created' || k === 'count' ? 'desc' : 'asc');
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

  // ---- Satır menüsü (zimmet işlemi, Sil) ----
  readonly menu = signal<{ id: string; item: EnvelopeRow; zimmet: RowAction | null; top: number; left: number } | null>(null);

  toggleMenu(item: EnvelopeRow, event: MouseEvent): void {
    event.stopPropagation();
    if (!item.id || this.menu()?.id === item.id) {
      this.menu.set(null);
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const width = 200;
    const height = 100;
    const top = rect.bottom + 4 + height > window.innerHeight ? rect.top - height - 4 : rect.bottom + 4;
    this.menu.set({ id: item.id, item, zimmet: this.zimmetAction(item), top, left: Math.max(8, rect.right - width) });
  }

  runMenu(action: 'zimmet' | 'delete'): void {
    const m = this.menu();
    this.menu.set(null);
    if (!m) return;
    if (action === 'zimmet') this.runAction(m.item, m.zimmet);
    else this.deleteEnvelope(m.item.id);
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
    const header = ['Zarf No', 'Ekleyen', 'Gideceği Yer', 'Alıcı Birim/Kişi', 'Adres', 'Evrak Sayısı', 'Kayıt Tarihi', 'Durum'];
    const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = rows.map(e => [
      e.envelopeNo,
      e.departmentTitle || e.departmentName,
      e.targetName,
      e.unitName,
      e.address,
      e.documentCount ?? 0,
      e.createdDate ? new Date(e.createdDate).toLocaleString('tr-TR') : '',
      e.statusLabel
    ].map(cell).join(';'));
    const blob = new Blob(['﻿' + [header.map(cell).join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Zarflar.csv';
    a.click();
    URL.revokeObjectURL(url);
  }


  // ---- Kargo Bilgisi popup'ı (Kargoya Verildi durumundaki zarflar) ----
  // Kargo kaydı zarfa değil dağıtım satırlarına bağlı olduğundan kayıt zarfın
  // evrakları üzerinden bulunur: evrakların kargo kayıtları çekilir ve zarfın
  // evraklarını en çok kapsayan (eşitlikte en son gönderilen) paket seçilir.
  readonly shipmentEnvelope = signal<EnvelopeRow | null>(null);
  readonly shipment = signal<OutgoingDocumentShipmentModel | null>(null);
  readonly shipmentLoading = signal(false);
  readonly shipmentError = signal<string | null>(null);
  readonly trackingCopied = signal(false);
  // Zarf Bilgileri bölümü; popup her açıldığında kapalı başlar.
  readonly envelopeInfoOpen = signal(false);
  // Paketteki evrakların ekranda kullanılan evrak numarası (QR kodu). Kargo
  // yanıtındaki documentNumber evrağın orijinal (karşı taraf) numarasıdır ve
  // çoğu kayıtta boştur; QR numarası zarfın evrak listesinden eşleştirilir.
  readonly shipmentDocNumbers = signal<Record<string, string>>({});

  // Paketteki Evraklar bölümü; popup her açıldığında kapalı başlar ve içerik
  // ilk açılışta GetById ile çekilir (sonraki açılışlarda aynı veri kullanılır).
  readonly packageOpen = signal(false);
  readonly packageLoading = signal(false);
  readonly packageError = signal<string | null>(null);
  readonly packageItems = signal<OutgoingDocumentShipmentItemModel[] | null>(null);

  async togglePackage(): Promise<void> {
    const open = !this.packageOpen();
    this.packageOpen.set(open);
    if (!open || this.packageItems() || this.packageLoading()) return;

    const shipmentId = this.shipment()?.id;
    if (!shipmentId) return;

    this.packageLoading.set(true);
    this.packageError.set(null);
    try {
      const fresh = await firstValueFrom(this.#shipmentService.getById(shipmentId));
      if (this.shipment()?.id !== shipmentId) return;
      this.packageItems.set(fresh?.items ?? []);
    } catch (err) {
      console.error('Paket içeriği alınamadı:', err);
      if (this.shipment()?.id === shipmentId) this.packageError.set('Paketteki evraklar alınamadı.');
    } finally {
      if (this.shipment()?.id === shipmentId) this.packageLoading.set(false);
    }
  }

  shipmentDocNo(outgoingDocumentId: string, fallback?: string | null): string {
    return this.shipmentDocNumbers()[outgoingDocumentId?.toLowerCase()] || fallback || '-';
  }
  readonly shipmentStatusLabels: Record<number, string> = ShipmentStatusLabels;
  readonly cargoCompanyLabels: Record<number, string> = CargoCompanyLabels;

  async openShipmentInfo(row: EnvelopeRow): Promise<void> {
    this.shipmentEnvelope.set(row);
    this.shipment.set(null);
    this.shipmentError.set(null);
    this.trackingCopied.set(false);
    this.envelopeInfoOpen.set(false);
    this.shipmentDocNumbers.set({});
    this.packageOpen.set(false);
    this.packageLoading.set(false);
    this.packageError.set(null);
    this.packageItems.set(null);
    this.shipmentLoading.set(true);

    try {
      const docs = await this.#envelopeDocumentService.getEnvelopeDocumentsByEnvelopeId(row.id);
      const docIds = new Set(docs.map(d => d.documentId?.toLowerCase()).filter(Boolean));
      const numbers: Record<string, string> = {};
      for (const d of docs) {
        if (d.documentId && d.qrCode) numbers[d.documentId.toLowerCase()] = d.qrCode;
      }
      if (this.shipmentEnvelope()?.id === row.id) this.shipmentDocNumbers.set(numbers);

      let best: OutgoingDocumentShipmentModel | null = null;
      let bestScore = -1;
      // Genellikle ilk evrak yeterlidir; kaydı olmayan evrakta sıradakine geçilir.
      for (const doc of docs) {
        if (!doc.documentId) continue;
        const list = await firstValueFrom(this.#shipmentService.getByOutgoingDocumentId(doc.documentId)).catch(() => []);
        for (const s of list ?? []) {
          const score = (s.items ?? []).filter(i => docIds.has(i.outgoingDocumentId?.toLowerCase())).length;
          const newer = best && new Date(s.sentDate).getTime() > new Date(best.sentDate).getTime();
          if (score > bestScore || (score === bestScore && newer)) {
            best = s;
            bestScore = score;
          }
        }
        if (best) break;
      }

      // Popup bu arada kapatılmış ya da başka zarfa geçilmiş olabilir.
      if (this.shipmentEnvelope()?.id !== row.id) return;
      if (best) {
        this.shipment.set(best);
      } else {
        this.shipmentError.set(docs.length ? 'Bu zarfa ait kargo kaydı bulunamadı.' : 'Zarfta evrak bulunamadı.');
      }
    } catch (err) {
      console.error('Kargo bilgisi alınamadı:', err);
      if (this.shipmentEnvelope()?.id === row.id) this.shipmentError.set('Kargo bilgisi alınamadı.');
    } finally {
      if (this.shipmentEnvelope()?.id === row.id) this.shipmentLoading.set(false);
    }
  }

  // Paketteki evrağın kaydına gider; popup kapanır.
  goToOutgoingDocument(outgoingDocumentId: string): void {
    if (!outgoingDocumentId) return;
    this.closeShipmentInfo();
    this.router.navigate(['/gidenevrak/outgoing/create', outgoingDocumentId]);
  }

  // ---- Kargo bilgisi yazdırma ----
  // Popup'taki bilgilerden (kargo, zarf, paketteki evraklar) sade bir A4 sayfası
  // oluşturulup yeni pencerede yazdırılır. Paket içeriği kargo kaydıyla birlikte
  // geldiği için ek istek atılmaz; pencere tıklama anında açılır, engellenmez.
  printShipment(): void {
    const env = this.shipmentEnvelope();
    const s = this.shipment();
    if (!env || !s) return;

    const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
    const fmt = (d?: string | null) => {
      if (!d) return '-';
      const date = new Date(d);
      return isNaN(date.getTime()) ? '-' : date.toLocaleString('tr-TR', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
      });
    };
    const row = (label: string, value: unknown, empty = '-') =>
      `<tr><th>${esc(label)}</th><td>${value ? esc(value).replace(/\n/g, '<br>') : `<span class="muted">${esc(empty)}</span>`}</td></tr>`;

    const items = this.packageItems() ?? s.items ?? [];
    const docRows = items.map((i, idx) => `
      <tr>
        <td class="num">${idx + 1}</td>
        <td class="mono">${esc(this.shipmentDocNo(i.outgoingDocumentId, i.documentNumber))}</td>
        <td>${esc(i.subject || '-')}</td>
      </tr>`).join('');

    const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<title>Kargo Bilgisi - ${esc(env.envelopeNo)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Segoe UI', Arial, sans-serif; font-size: 12px; color: #1e293b; }
  .head { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: 10px; border-bottom: 2px solid #1c2b4a; }
  .head h1 { margin: 0; font-size: 18px; color: #1c2b4a; }
  .head .sub { margin-top: 2px; font-size: 12px; color: #475569; letter-spacing: .04em; }
  .head .meta { text-align: right; font-size: 11px; color: #64748b; }
  h2 { margin: 18px 0 6px; font-size: 13px; color: #115b87; }
  table { width: 100%; border-collapse: collapse; }
  .info th { width: 34%; text-align: left; font-weight: 600; color: #64748b; }
  .info th, .info td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
  .info td { font-weight: 600; }
  .docs th { text-align: left; font-size: 11px; color: #475569; background: #f1f5f9; }
  .docs th, .docs td { padding: 6px 8px; border: 1px solid #e2e8f0; vertical-align: top; }
  .num { width: 36px; text-align: center; }
  .mono { font-variant-numeric: tabular-nums; letter-spacing: .03em; white-space: nowrap; }
  .muted { color: #94a3b8; font-weight: 400; font-style: italic; }
  .foot { margin-top: 28px; font-size: 10px; color: #94a3b8; text-align: right; }
</style>
</head>
<body onload="window.print(); window.close();">
  <div class="head">
    <div>
      <h1>Kargo Bilgisi</h1>
      <div class="sub">${esc(env.envelopeNo)}</div>
    </div>
    <div class="meta">Yazdırma: ${esc(fmt(new Date().toISOString()))}</div>
  </div>

  <h2>Kargo Bilgileri</h2>
  <table class="info">
    ${row('Kargo Firması', s.cargoCompanyName || this.cargoCompanyLabels[s.cargoCompany])}
    ${row('Takip Numarası', s.trackingNumber)}
    ${row('Gönderim Tarihi', fmt(s.sentDate))}
    ${row('Kargoya Veren', s.sentUserFullName)}
    ${s.externalInstitutionName ? row('Paket Alıcısı', s.externalInstitutionName) : ''}
    ${s.deliveredDate ? row('Teslim Tarihi', fmt(s.deliveredDate)) : ''}
  </table>

  <h2>Zarf Bilgileri</h2>
  <table class="info">
    ${row('Gönderen', env.departmentName)}
    ${row('Alıcı Kurum', env.targetName)}
    ${row('Alıcı Birim/Kişi', env.unitName, 'Girilmedi')}
    ${row('Adres', env.address, 'Girilmedi')}
  </table>

  <h2>Paketteki Evraklar (${items.length})</h2>
  ${items.length ? `<table class="docs">
    <thead><tr><th class="num">#</th><th>Evrak No</th><th>Konu</th></tr></thead>
    <tbody>${docRows}</tbody>
  </table>` : '<div class="muted">Pakette evrak bulunamadı.</div>'}

  <div class="foot">Dijital Evrak Takip Sistemi</div>
</body>
</html>`;

    const win = window.open('', '_blank', 'width=820,height=900');
    if (!win) {
      this.#toast.showToast('Uyarı', 'Yazdırma penceresi açılamadı. Tarayıcının açılır pencere engelini kontrol edin.', 'warning');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
  }

  closeShipmentInfo(): void {
    this.shipmentEnvelope.set(null);
    this.shipment.set(null);
    this.shipmentError.set(null);
    this.shipmentLoading.set(false);
  }

  // Takip numarası kargo firmasının sitesinde aranmak üzere kopyalanır; sonuç
  // butonun kendisinde gösterilir (ayrı bir bildirim çıkmaz).
  async copyTrackingNumber(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.trackingCopied.set(true);
      setTimeout(() => this.trackingCopied.set(false), 1500);
    } catch {
      this.#toast.showToast('Uyarı', 'Takip numarası kopyalanamadı', 'warning');
    }
  }

  constructor(
    private router: Router,
    private state: ZimmetStateService) {
    this.loadDepartments();
  }

  private loadDepartments(): void {
    this.#departmentService.getDepartments().subscribe({
      next: (res) => this.departments.set(res),
      error: (err) => {
        console.error(err);
        this.#toast.showToast('Hata', 'Birimler yüklenemedi', 'error');
      }
    });
  }

  // Teslim edilmiş zarf: salt okunur Teslim Bilgisi ekranı.
  goToGidenZimmet(envelopeId: string) {
    this.state.setEnvelopeId(envelopeId);
    this.router.navigate(['/gidenzimmet']);
  }

  // Teslim Al / Teslim Et: QR okutma ekranına gidilir; etiket numarası query param
  // ile taşınarak zarf orada otomatik aranır ve ilgili sekme (Teslim Al = self,
  // Teslim Et = external) seçili gelir.
  goToZimmetScan(envelopeNo: string, mode: 'self' | 'external') {
    this.router.navigate(['/gidenevrak/zimmet'], { queryParams: { envelopeNo, mode } });
  }

  goToDetail(envelopeId: string) {
    this.#envelopeService.setSelectedEnvelope(envelopeId);
    this.router.navigate(['/ticket']);
  }

  // Ticket sayfası seçili zarf yoksa "Etiket Oluştur" formuyla açılır;
  // önceki bir "Detaya Git" seçimi kalmış olmasın diye önce temizlenir.
  goToCreate() {
    this.#envelopeService.clearSelectedEnvelope();
    this.router.navigate(['/ticket']);
  }
  deleteEnvelope(id: string) {
    this.#toast.showSwal(
      'Zarfı Sil?',
      'Zarfı silmek istiyor musunuz?',
      'Sil',
      () => {
        this.#http.delete(`api/envelopes/${id}`).subscribe(() => {
          this.result.reload();
          this.#toast.showToast(
            'Bilgi',
            'Zarf Silindi.',
            'info'
          );
        });
      }
    );
  }
}