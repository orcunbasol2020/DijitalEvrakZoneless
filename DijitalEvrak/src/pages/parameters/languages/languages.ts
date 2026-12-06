import { ChangeDetectionStrategy, Component, computed, inject, signal, ViewEncapsulation } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { FlexiToastService } from 'flexi-toast';
import GenericModel from '../../../../components/generic-model/generic-model';
import { Language, LanguageModel, initialLanguage } from '../../../services/language';

type StatusFilter = 'all' | 'active' | 'passive';

/**
 * Diller: evrak kaydında seçilen diller ve OCR desteği.
 * Görünüm Roller sayfasıyla ortak: başlık araçlı liste kartı, satıra tıklayınca düzenleme, satırdaki
 * anahtarla anında aktif / pasif. Liste kısa olduğu için sayfalama yok.
 */
@Component({
  imports: [
    GenericModel,
    FormsModule,
    CommonModule
  ],
  templateUrl: './languages.html',
  // Kart iskeleti (st-*), boş durum (sp-*), tablo / pencere (zl-*) ve anahtar / süzgeç (rl-*) paylaşılır
  styleUrls: [
    '../../settings/settings.css',
    '../../support/support.css',
    '../../zimmetlerim/zimmetlerim.css',
    '../../users/role/role.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class Languages {
  readonly #languageService = inject(Language);
  readonly #toast = inject(FlexiToastService);

  readonly result = httpResource<LanguageModel[]>(() => "api/Languages/GetAll", {});
  readonly data = computed(() => (this.result.value() ?? []).filter(l => !l.isDeleted));
  readonly loading = computed(() => this.result.isLoading());

  // Aktif / pasif geçişi sunucuya gidene kadar ekranda anında görünsün diye yerel tutulur; hata olursa geri alınır
  readonly #activeOverrides = signal<Record<string, boolean>>({});

  isActive(item: LanguageModel): boolean {
    const override = item.id ? this.#activeOverrides()[item.id] : undefined;
    return override ?? item.isActive;
  }

  // ---- Filtre / arama ----
  readonly statusFilter = signal<StatusFilter>('all');
  readonly searchQuery = signal('');
  readonly sortDirection = signal<'asc' | 'desc'>('asc');

  readonly totalCount = computed(() => this.data().length);
  readonly activeCount = computed(() => this.data().filter(l => this.isActive(l)).length);
  readonly passiveCount = computed(() => this.totalCount() - this.activeCount());

  readonly isFiltering = computed(() => !!this.searchQuery().trim() || this.statusFilter() !== 'all');

  readonly filteredLanguages = computed(() => {
    const q = this.searchQuery().trim().toLocaleLowerCase('tr-TR');
    const status = this.statusFilter();
    const dir = this.sortDirection() === 'asc' ? 1 : -1;

    return this.data()
      .filter(l => status === 'all' || (status === 'active') === this.isActive(l))
      .filter(l => !q || (l.name ?? '').toLocaleLowerCase('tr-TR').includes(q))
      .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '', 'tr-TR') * dir);
  });

  clearFilters(): void {
    this.searchQuery.set('');
    this.statusFilter.set('all');
  }

  toggleSort(): void {
    this.sortDirection.update(d => d === 'asc' ? 'desc' : 'asc');
  }

  refresh(): void {
    this.#activeOverrides.set({});
    this.result.reload();
  }

  // ---- Ekle / düzenle penceresi ----
  readonly modalVisible = signal(false);
  readonly saving = signal(false);
  readonly editingId = signal<string | null>(null);

  form: LanguageModel = { ...initialLanguage };

  openCreateModal() {
    this.editingId.set(null);
    this.form = { ...initialLanguage };
    this.modalVisible.set(true);
  }

  openEditModal(item: LanguageModel) {
    this.editingId.set(item.id ?? null);
    this.form = { ...item, isActive: this.isActive(item) };
    this.modalVisible.set(true);
  }

  closeModal() {
    if (this.saving()) return;
    this.modalVisible.set(false);
  }

  save() {
    if (!this.form.name?.trim()) {
      this.#toast.showToast('Uyarı', 'Dil adı zorunludur', 'warning');
      return;
    }

    this.saving.set(true);
    const id = this.editingId();

    const request$ = id
      ? this.#languageService.update({ id, name: this.form.name, ocrSupport: this.form.ocrSupport, isActive: this.form.isActive })
      : this.#languageService.create({ name: this.form.name, ocrSupport: this.form.ocrSupport, isActive: this.form.isActive });

    request$.subscribe({
      next: () => {
        this.#toast.showToast('Başarılı', id ? 'Dil güncellendi' : 'Dil eklendi', 'success');
        this.saving.set(false);
        this.modalVisible.set(false);
        this.refresh();
      },
      error: () => {
        this.saving.set(false);
        this.#toast.showToast('Hata', 'İşlem sırasında bir hata oluştu', 'error');
      }
    });
  }

  toggleActive(item: LanguageModel) {
    if (!item.id) return;
    const id = item.id;
    const previous = this.isActive(item);
    const next = !previous;

    this.#activeOverrides.update(o => ({ ...o, [id]: next }));

    this.#languageService.update({ id, isActive: next }).subscribe({
      error: () => {
        this.#activeOverrides.update(o => ({ ...o, [id]: previous }));
        this.#toast.showToast('Hata', 'Durum güncellenemedi', 'error');
      }
    });
  }

  delete(item: LanguageModel) {
    if (!item.id) return;

    this.#toast.showSwal('Dili Sil', `"${item.name}" dili silinsin mi?`, 'Sil', () => {
      this.#languageService.delete(item.id!).subscribe({
        next: () => {
          this.#toast.showToast('Başarılı', 'Dil silindi', 'success');
          this.refresh();
        },
        error: () => {
          this.#toast.showToast('Hata', 'Silme işlemi başarısız', 'error');
        }
      });
    });
  }
}
