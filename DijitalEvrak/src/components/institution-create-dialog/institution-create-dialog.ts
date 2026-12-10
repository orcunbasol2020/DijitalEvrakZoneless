import {
  AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal,
  viewChild, ViewEncapsulation
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FlexiToastService } from 'flexi-toast';
import {
  CREATABLE_INSTITUTION_TYPES, EXTERNAL_INSTITUTION_TYPE_LABELS, ExternalInstitution, ExternalInstitutionModel,
  ExternalInstitutionType
} from '../../services/external-institution';
import { incomingErrorMessage } from '../../services/incomingdocument';

const NAME_MAX = 300;
const ADDRESS_MAX = 300;

/**
 * "Nereden" listesinde bulunamayan dış kurumu ekleme penceresi (Yönetici, Gelen Evrak, Ön Kayıt). Kurum ComAgency'ye
 * 10000'den başlayan sıradaki Id ile yazılır ve herkesin aramasında çıkar. Aynı adda kurum varsa yenisi açılmaz,
 * o seçilir. Atlas aktarımında elle eklenen kurum DETSİS kodsuz (dilekçe gibi) gider.
 */
@Component({
  selector: 'app-institution-create-dialog',
  templateUrl: './institution-create-dialog.html',
  styleUrl: './institution-create-dialog.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class InstitutionCreateDialog implements AfterViewInit {
  readonly #service = inject(ExternalInstitution);
  readonly #toast = inject(FlexiToastService);

  /** Aramaya yazılan metin; ad alanına önceden konur */
  readonly initialName = input('');
  /** Eklenen ya da aynı adla zaten kayıtlı kurum; vazgeçilirse null */
  readonly closed = output<ExternalInstitutionModel | null>();

  readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly nameInput = viewChild.required<ElementRef<HTMLInputElement>>('nameInput');

  readonly nameMax = NAME_MAX;
  readonly addressMax = ADDRESS_MAX;
  readonly types = CREATABLE_INSTITUTION_TYPES.map(value => ({ value, label: EXTERNAL_INSTITUTION_TYPE_LABELS[value] }));
  readonly missionType = ExternalInstitutionType.Misyon;

  readonly name = signal('');
  readonly type = signal(ExternalInstitutionType.Kurum);
  readonly address = signal('');
  readonly saving = signal(false);

  readonly canSave = computed(() => !this.saving() && this.name().trim().length >= 2);

  ngAfterViewInit(): void {
    this.name.set(this.initialName().trim().slice(0, NAME_MAX));
    this.dialog().nativeElement.showModal();
    this.nameInput().nativeElement.focus();
  }

  save(): void {
    if (!this.canSave()) return;
    this.saving.set(true);
    this.#service.create({
      name: this.name().trim(),
      type: this.type(),
      address: this.address().trim() || null,
    }).subscribe({
      next: res => {
        this.saving.set(false);
        this.#toast.showToast(res.alreadyExists ? 'Bilgi' : 'Başarılı', res.alreadyExists
          ? `"${res.institution.name}" zaten kayıtlı; o seçildi.`
          : `"${res.institution.name}" eklendi ve seçildi.`, res.alreadyExists ? 'info' : 'success');
        this.#close(res.institution);
      },
      error: (err: HttpErrorResponse) => {
        this.saving.set(false);
        this.#toast.showToast('Hata', incomingErrorMessage(err,
          err?.status === 404 || err?.status === 405 ? 'Sunucuda kurum ekleme özelliği henüz yok.'
            : err?.status === 403 ? 'Kurum ekleme yetkiniz yok.' : 'Kurum eklenemedi.'), 'error');
      }
    });
  }

  cancel(): void {
    if (this.saving()) return;
    this.#close(null);
  }

  /** İşlem sürerken Esc kapatmasın */
  onCancel(event: Event): void {
    event.preventDefault();
    this.cancel();
  }

  #close(result: ExternalInstitutionModel | null): void {
    const d = this.dialog().nativeElement;
    if (d.open) d.close();
    this.closed.emit(result);
  }
}
