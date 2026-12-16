import { ChangeDetectionStrategy, Component, computed, inject, signal, ViewEncapsulation } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import GenericModel from '../../../../components/generic-model/generic-model';
import { FlexiToastService } from 'flexi-toast';
import { DeliveryPinService } from '../../../services/delivery-pin';

/** GET api/DeliveryPins/GetAll satırı (PIN dönmez; yalnızca tarihler ve kilit durumu) */
export interface DeliveryPinRow {
  userId: string;
  userName?: string | null;
  fullName?: string | null;
  departmentName?: string | null;
  /** Kullanıcı kaynakta artık yoksa null */
  isActive?: boolean | null;
  /** UTC */
  createdDate: string;
  updatedDate?: string | null;
  lastUsedDate?: string | null;
  failedAttemptCount: number;
  /** Yalnızca etkin kilit; süresi dolmuşsa boş */
  lockedUntilUtc?: string | null;
}

type StatusFilter = 'all' | 'used' | 'unused' | 'locked';

const PAGE_SIZE = 50;

/**
 * Evrak biriminde yerinde teslim için kişisel teslim PIN'i belirlemiş kişiler. Yalnızca yönetici görür;
 * liste tek seferde gelir, arama ve süzme tarayıcıda yapılır.
 */
@Component({
  imports: [GenericModel, FormsModule, DatePipe],
  templateUrl: './teslim-pinleri.html',
  // Kullanıcı Girişleri ekranıyla aynı görsel dil (st-*, sp-*, zl-*, ll-*)
  styleUrls: [
    '../../settings/settings.css',
    '../../support/support.css',
    '../../zimmetlerim/zimmetlerim.css',
    '../login-logs/login-logs.css',
    './teslim-pinleri.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class TeslimPinleri {
  readonly #pinService = inject(DeliveryPinService);
  readonly #toast = inject(FlexiToastService);

  readonly searchInput = signal('');
  readonly statusFilter = signal<StatusFilter>('all');
  readonly currentPage = signal(1);
  /** Kilidi açılmakta olan kişi (düğmeyi beklerken kapatmak için) */
  readonly unlockingId = signal<string | null>(null);

  readonly result = httpResource<DeliveryPinRow[]>(() => 'api/DeliveryPins/GetAll');

  // Not: hata durumundaki bir resource'ta value() istisna fırlatır; önce hasValue() ile bakılır.
  readonly allRows = computed(() => this.result.hasValue() ? (this.result.value() ?? []) : []);
  readonly loading = computed(() => this.result.isLoading());
  readonly error = computed(() => this.result.error());

  readonly usedCount = computed(() => this.allRows().filter(r => !!r.lastUsedDate).length);
  readonly lockedCount = computed(() => this.allRows().filter(r => this.isLocked(r)).length);

  readonly isFiltering = computed(() => !!this.searchInput().trim() || this.statusFilter() !== 'all');

  readonly rows = computed(() => {
    const term = this.searchInput().trim().toLocaleLowerCase('tr');
    const filter = this.statusFilter();

    return this.allRows().filter(r => {
      if (filter === 'used' && !r.lastUsedDate) return false;
      if (filter === 'unused' && r.lastUsedDate) return false;
      if (filter === 'locked' && !this.isLocked(r)) return false;
      if (!term) return true;
      return [r.fullName, r.userName, r.departmentName]
        .some(v => (v ?? '').toLocaleLowerCase('tr').includes(term));
    });
  });

  // ---- Sayfalama (tarayıcıda) ----
  readonly totalPages = computed(() => Math.max(1, Math.ceil(this.rows().length / PAGE_SIZE)));
  readonly page = computed(() => Math.min(this.currentPage(), this.totalPages()));
  readonly pagedRows = computed(() => this.rows().slice((this.page() - 1) * PAGE_SIZE, this.page() * PAGE_SIZE));
  readonly pageNumbers = computed(() => Array.from({ length: this.totalPages() }, (_, i) => i + 1));
  readonly pageRangeStart = computed(() => this.rows().length === 0 ? 0 : (this.page() - 1) * PAGE_SIZE + 1);
  readonly pageRangeEnd = computed(() => Math.min(this.page() * PAGE_SIZE, this.rows().length));

  goToPage(page: number): void {
    this.currentPage.set(Math.min(Math.max(page, 1), this.totalPages()));
  }

  setSearch(value: string): void {
    this.searchInput.set(value);
    this.currentPage.set(1);
  }

  setStatusFilter(value: StatusFilter): void {
    this.statusFilter.set(value);
    this.currentPage.set(1);
  }

  clearFilters(): void {
    this.searchInput.set('');
    this.statusFilter.set('all');
    this.currentPage.set(1);
  }

  refresh(): void {
    this.result.reload();
  }

  /** Kilitli ya da hatalı denemesi olan kişide gösterilir; PIN değişmez, yalnızca kilit ve sayaç sıfırlanır. */
  canUnlock(row: DeliveryPinRow): boolean {
    return this.isLocked(row) || row.failedAttemptCount > 0;
  }

  unlock(row: DeliveryPinRow): void {
    if (this.unlockingId()) return;
    const name = row.fullName || row.userName || 'Bu kişi';
    const question = this.isLocked(row)
      ? `${name} adlı kişinin teslim PIN'inin kilidi açılsın mı? PIN aynı kalır, hatalı deneme sayacı sıfırlanır.`
      : `${name} adlı kişinin hatalı deneme sayacı (${row.failedAttemptCount}) sıfırlansın mı? PIN aynı kalır.`;

    this.#toast.showSwal('Teslim PIN Kilidini Aç', question, 'Kilidi Aç', () => {
      this.unlockingId.set(row.userId);
      this.#pinService.unlock(row.userId).subscribe({
        next: res => {
          this.unlockingId.set(null);
          if (res?.data?.unlocked) {
            this.#toast.showToast('Başarılı', res.message || 'Kilit açıldı', 'success');
            // Listeyi yeniden çekmeden satırı günceller
            this.result.update(rows => rows?.map(r =>
              r.userId === row.userId ? { ...r, failedAttemptCount: 0, lockedUntilUtc: null } : r));
          } else {
            this.#toast.showToast('Açılamadı', res?.message || 'Kilit açılamadı', 'warning');
            this.result.reload();
          }
        },
        error: err => {
          this.unlockingId.set(null);
          console.error('Teslim PIN kilidi açılamadı:', err);
          this.#toast.showToast('Hata', 'Kilit açılamadı. Lütfen tekrar deneyin.', 'error');
        }
      });
    });
  }

  // ---- Görüntüleme yardımcıları ----
  isLocked(row: DeliveryPinRow): boolean {
    return !!row.lockedUntilUtc && new Date(this.toLocalDate(row.lockedUntilUtc)) > new Date();
  }

  /** Backend UTC verir; saat dilimi eki yoksa ekleyerek yerel saate doğru çevrilmesini sağlar. */
  toLocalDate(value: string | null | undefined): string {
    if (!value) return '';
    return /Z|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
  }

  /** PIN hiç değiştirilmediyse son değişiklik, ilk belirleme tarihiyle aynıdır. */
  wasChanged(row: DeliveryPinRow): boolean {
    return !!row.updatedDate && row.updatedDate !== row.createdDate;
  }
}
