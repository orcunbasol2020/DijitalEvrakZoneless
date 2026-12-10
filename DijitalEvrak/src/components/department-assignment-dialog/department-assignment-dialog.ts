import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal,
  viewChild, ViewEncapsulation
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FlexiToastService } from 'flexi-toast';
import { DepartmentAssignmentModel, UserService } from '../../services/user';
import { Department, DepartmentModel } from '../../services/department';
import { incomingErrorMessage } from '../../services/incomingdocument';
import { DepartmentId } from '../../models/ids';
import { UserModel } from '../../pages/users/users';

const NOTE_MAX = 250;
const RESULT_LIMIT = 40;

/**
 * Kullanıcının birimini düzeltme penceresi (Yönetici, Gelen Evrak). Birim kaynak sistemden gelir; burada yapılan
 * düzeltme UserDepartmentAssignments'a yazılır ve yalnızca bu uygulamayı etkiler. Oturum kapanmaz: sunucu birimi
 * (ve birim sorumlusunun genel müdürlük kapsamını) her istekte veritabanından okur, değişiklik hemen geçerlidir;
 * yalnızca kullanıcının girişte saklanan departmentId'si yeniden girişe kadar eski kalır.
 * Bkz. backend degisiklik_notlari/kullanici_birim_duzeltme.md
 */
@Component({
  selector: 'app-department-assignment-dialog',
  imports: [DatePipe],
  templateUrl: './department-assignment-dialog.html',
  styleUrl: './department-assignment-dialog.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DepartmentAssignmentDialog implements AfterViewInit {
  readonly #userService = inject(UserService);
  readonly #departmentService = inject(Department);
  readonly #toast = inject(FlexiToastService);

  readonly user = input.required<UserModel>();
  /** changed: birim değişti (liste yenilensin) */
  readonly closed = output<boolean>();

  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly noteMax = NOTE_MAX;

  readonly assignment = signal<DepartmentAssignmentModel | null>(null);
  readonly loading = signal(true);
  /** Uç yok (gövdesiz 404 / 405) ya da okunamadı */
  readonly loadError = signal<string | null>(null);

  readonly departments = signal<DepartmentModel[]>([]);
  readonly #byId = computed(() => new Map(this.departments().map(d => [d.id, d])));

  readonly search = signal('');
  readonly selectedId = signal<DepartmentId | null>(null);
  readonly note = signal('');
  readonly saving = signal(false);

  /** Şu an geçerli birim: düzeltme varsa o, yoksa kaynak sistemdeki */
  readonly currentId = computed(() => {
    const a = this.assignment();
    return a?.assignedDepartmentId ?? a?.sourceDepartmentId ?? this.user().departmentId ?? null;
  });

  readonly results = computed(() => {
    const q = this.search().trim().toLocaleLowerCase('tr');
    if (q.length < 2) return [];
    return this.departments()
      .filter(d => d.name.toLocaleLowerCase('tr').includes(q) || (d.shortName ?? '').toLocaleLowerCase('tr').includes(q))
      .slice(0, RESULT_LIMIT);
  });

  readonly selected = computed(() => {
    const id = this.selectedId();
    return id != null ? this.#byId().get(id) ?? null : null;
  });

  readonly canSave = computed(() =>
    !this.saving() && !this.loadError() && this.selectedId() != null && this.selectedId() !== this.currentId());

  ngAfterViewInit(): void {
    this.dialog().nativeElement.showModal();
    const userId = this.user().id;
    if (!userId) return;
    this.#userService.getDepartmentAssignment(userId).subscribe({
      next: a => { this.assignment.set(a); this.loading.set(false); },
      error: (err: HttpErrorResponse) => {
        this.loading.set(false);
        this.loadError.set(incomingErrorMessage(err,
          err?.status === 404 || err?.status === 405 ? 'Sunucuda birim düzeltme özelliği henüz yok.'
            : err?.status === 403 ? 'Birim düzeltme yetkiniz yok.' : 'Birim bilgisi alınamadı.'));
      }
    });
    // Misyonlar dahil: kullanıcıların yarısından fazlası temsilciliklerde
    this.#departmentService.getDepartments(true).subscribe({ next: list => this.departments.set(list ?? []) });
  }

  /** Birimin üst birimi (aynı adlı birimleri ayırt etmek için) */
  parentName(d: DepartmentModel): string {
    const p = d.parentId != null ? this.#byId().get(d.parentId) : undefined;
    return p ? (p.shortName || p.name) : '';
  }

  pick(d: DepartmentModel): void {
    this.selectedId.set(d.id);
  }

  save(): void {
    const userId = this.user().id;
    const id = this.selectedId();
    if (!userId || id == null || !this.canSave()) return;
    this.saving.set(true);
    const note = this.note().trim().slice(0, NOTE_MAX) || null;
    this.#userService.setDepartmentAssignment(userId, id, note).subscribe({
      next: res => this.#done(res?.message || 'Kullanıcının birimi güncellendi.'),
      error: err => this.#fail(err)
    });
  }

  resetToSource(): void {
    const userId = this.user().id;
    if (!userId || this.saving()) return;
    this.saving.set(true);
    this.#userService.clearDepartmentAssignment(userId).subscribe({
      next: res => this.#done(res?.message || 'Kullanıcının birimi kaynak sistemdeki birime döndü.'),
      error: err => this.#fail(err)
    });
  }

  close(changed = false): void {
    if (this.saving()) return;
    const d = this.dialog().nativeElement;
    if (d.open) d.close();
    this.closed.emit(changed);
  }

  /** İşlem sürerken Esc kapatmasın */
  onCancel(event: Event): void {
    event.preventDefault();
    this.close();
  }

  #done(message: string): void {
    this.saving.set(false);
    this.#toast.showToast('Başarılı', message, 'success');
    this.close(true);
  }

  #fail(err: HttpErrorResponse): void {
    this.saving.set(false);
    this.#toast.showToast('Hata', incomingErrorMessage(err,
      err?.status === 404 || err?.status === 405 ? 'Sunucuda birim düzeltme özelliği henüz yok.'
        : err?.status === 403 ? 'Birim düzeltme yetkiniz yok.' : 'Birim güncellenemedi.'), 'error');
  }
}
