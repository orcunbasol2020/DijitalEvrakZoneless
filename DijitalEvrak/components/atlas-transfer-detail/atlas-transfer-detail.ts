import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FlexiToastService } from 'flexi-toast';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import {
  AtlasEypValidation,
  AtlasTransferAttempt,
  AtlasTransferDocument,
  AtlasTransferPackage,
  AtlasTransferService,
  ATLAS_MAPPING_NOTE,
  attemptOutcome,
  isAtlasDuplicateError,
  utc
} from '../../src/services/atlas-transfer';
import { incomingErrorMessage } from '../../src/services/incomingdocument';
import { Common } from '../../src/services/common';
import { RoleService } from '../../src/services/role-service';
import { formatFileSize } from '../../src/models/incoming-document-attachment.model';
import { PublishStatusEnum, PublishStatusLabels } from '../../src/models/publishstatus.model';

/** Yayın durumunun rozet tonu (aa-badge-*) ve simgesi. */
export const TRANSFER_STATUS_TONE: Record<PublishStatusEnum, { tone: string; icon: string }> = {
  [PublishStatusEnum.Yayinlanmadi]: { tone: 'muted', icon: 'unpublished' },
  [PublishStatusEnum.AktarimSirasinda]: { tone: 'info', icon: 'hourglass_top' },
  [PublishStatusEnum.Aktariliyor]: { tone: 'info', icon: 'sync' },
  [PublishStatusEnum.Yayinlandi]: { tone: 'ok', icon: 'verified' },
  [PublishStatusEnum.AktarimHatali]: { tone: 'error', icon: 'error' },
};

const TEST_PACKAGE = 'test';

/** Doğrulama sonucunun kutu tonu, simgesi ve başlığı. */
const VALIDATION_VIEW: Record<AtlasEypValidation['result'], { tone: string; icon: string; title: string }> = {
  Valid: { tone: 'ok', icon: 'verified', title: 'Paket Atlas\'a gönderilmeye uygun.' },
  Invalid: { tone: 'error', icon: 'error', title: 'Paket Atlas\'a gönderilmeye uygun değil.' },
  ServiceError: { tone: 'warn', icon: 'cloud_off', title: 'Doğrulama yapılamadı. Daha sonra tekrar deneyin.' },
};

/**
 * Gelen evrakın Atlas aktarım detayı: yayın durumu, EYP paketleri (indirilebilir) ve gönderim
 * denemeleri; durum Aktarım Hatalı ise Yeniden Dene; paketi göndermeden Atlas'ta Doğrula. Atlas Aktarım sayfasındaki pencerede ve
 * Evrak Kayıt ekranının Aktarım sekmesinde kullanılır. Yönetici ve evrak kayıt personeli (Gelen Evrak)
 * görür; paket evrakın içeriğini taşıdığı için üretme / indirme yalnızca yönetici (canManagePackages).
 * Stiller aa-* (atlas-transfer-detail.css).
 */
@Component({
  selector: 'app-atlas-transfer-detail',
  standalone: true,
  imports: [DatePipe, RouterLink],
  templateUrl: './atlas-transfer-detail.html',
  styleUrl: './atlas-transfer-detail.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class AtlasTransferDetail {
  readonly #service = inject(AtlasTransferService);
  readonly #toast = inject(FlexiToastService);
  readonly #common = inject(Common);

  readonly documentId = input<string | null>(null);
  // Başlıkta evrak no ve konu (Evrak Kayıt'ta zaten görünüyor, orada kapatılır)
  readonly showHeader = input(true);
  // Yeniden Dene eksik bilgi yüzünden reddedilirse Evrak Kayıt'a bağlantı verilir
  readonly editLink = input(false);
  /** Yeniden Dene başarılı oldu; çağıran sayfa kendi listelerini yeniler. */
  readonly changed = output<void>();
  // Paket evrakın içeriğini taşır: üretme / indirme yalnızca yönetici (backend de sınırlar)
  readonly canManagePackages = input(inject(RoleService).hasAny(['Yönetici']));
  // Nedenler ayrı Hata Detayı sekmesinde gösteriliyorsa doğrulama kutusunda yalnızca sonuç ve bağlantı kalır
  readonly errorsInTab = input(false);
  /** Atlas'ta Doğrula sonuçlandı (Hata Detayı sekmesi nedenleri buradan alır). */
  readonly validated = output<AtlasEypValidation>();
  /** Doğrulama kutusundaki "Hata Detayı" bağlantısı. */
  readonly showErrors = output<void>();

  readonly detail = signal<AtlasTransferDocument | null>(null);
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);
  readonly retrying = signal(false);
  readonly retryError = signal<string | null>(null);
  // İndirilmekte olan paketin id'si; test paketi üretilirken TEST_PACKAGE
  readonly downloading = signal<string | null>(null);
  readonly testPackage = TEST_PACKAGE;
  // Atlas'ta Doğrula: sonuç kalıcı değildir, evrak değişince ya da sayfa yenilenince silinir
  readonly validating = signal(false);
  readonly validation = signal<AtlasEypValidation | null>(null);
  readonly validationError = signal<string | null>(null);
  readonly validationView = computed(() => {
    const v = this.validation();
    return v ? VALIDATION_VIEW[v.result] ?? VALIDATION_VIEW.ServiceError : null;
  });

  readonly utc = utc;
  readonly outcome = attemptOutcome;
  readonly size = formatFileSize;

  readonly status = computed<PublishStatusEnum>(() =>
    (this.detail()?.status as PublishStatusEnum | null) || PublishStatusEnum.Yayinlanmadi);
  readonly statusLabel = computed(() => PublishStatusLabels[this.status()] ?? 'Bilinmiyor');
  readonly statusTone = computed(() => TRANSFER_STATUS_TONE[this.status()] ?? TRANSFER_STATUS_TONE[PublishStatusEnum.Yayinlanmadi]);
  readonly canRetry = computed(() => this.status() === PublishStatusEnum.AktarimHatali);
  readonly isTransferring = computed(() => this.status() === PublishStatusEnum.Aktariliyor);
  readonly mappingNote = ATLAS_MAPPING_NOTE;
  // Etkin paketin son hatası 409 ise Yeniden Dene'den önce Atlas'ta bakılmalı
  readonly duplicateWarning = computed(() =>
    this.canRetry() && isAtlasDuplicateError(this.detail()?.packages.find(p => p.isActive)?.lastError));

  #sub?: Subscription;
  #validateSub?: Subscription;

  constructor() {
    effect(() => {
      const id = this.documentId();
      untracked(() => {
        this.retryError.set(null);
        this.detail.set(null);
        this.#validateSub?.unsubscribe();
        this.validating.set(false);
        this.validation.set(null);
        this.validationError.set(null);
        if (id) this.load();
      });
    });
  }

  load(): void {
    const id = this.documentId();
    if (!id) return;
    this.#sub?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    this.#sub = this.#service.getDocument(id).subscribe({
      next: d => {
        this.detail.set(d);
        this.loading.set(false);
      },
      error: err => {
        this.loadError.set(incomingErrorMessage(err, 'Aktarım bilgisi alınamadı.'));
        this.loading.set(false);
      }
    });
  }

  retry(): void {
    const id = this.documentId();
    const userId = this.#common.user()?.id;
    if (!id || !userId || this.retrying()) return;

    this.retrying.set(true);
    this.retryError.set(null);
    this.#service.retry(id, userId).subscribe({
      next: res => {
        this.retrying.set(false);
        this.#toast.showToast('Yeniden sıraya alındı', res?.message || 'Evrak yeniden Atlas aktarım sırasına alındı.', 'success');
        this.load();
        this.changed.emit();
      },
      error: err => {
        this.retrying.set(false);
        // Evrakta hâlâ eksik bilgi varsa backend nedeni açıklar; kullanıcı düzeltip tekrar dener
        this.retryError.set(incomingErrorMessage(err, 'Evrak yeniden Atlas aktarım sırasına alınamadı.'));
      }
    });
  }

  async download(pkg: AtlasTransferPackage): Promise<void> {
    const d = this.detail();
    if (!d || !pkg.fileExists || this.downloading()) return;
    this.downloading.set(pkg.id);
    try {
      await this.#service.downloadPackage(d.documentId, pkg.id, `${d.qrCode || 'paket'}.eyp`);
    } catch (e) {
      this.#toast.showToast('Paket indirilemedi', (e as Error).message, 'error');
    } finally {
      this.downloading.set(null);
    }
  }

  // Evrakın şimdiki haliyle test paketi; kaydedilmez, kuyruğu etkilemez
  async generate(): Promise<void> {
    const d = this.detail();
    if (!d || this.downloading()) return;
    this.downloading.set(TEST_PACKAGE);
    try {
      await this.#service.generatePackage(d.documentId, `${d.qrCode || 'paket'}_test.eyp`);
    } catch (e) {
      this.#toast.showToast('Test paketi üretilemedi', (e as Error).message, 'error');
    } finally {
      this.downloading.set(null);
    }
  }

  // Evrakın kayıtlı bilgileriyle paketi gönderilmeden doğrulatır; kuyruk ve yayın durumu değişmez
  validate(): void {
    const id = this.documentId();
    if (!id || this.validating()) return;
    this.validating.set(true);
    this.validation.set(null);
    this.validationError.set(null);
    this.#validateSub = this.#service.validate(id).subscribe({
      next: v => {
        this.validation.set(v);
        this.validating.set(false);
        this.validated.emit(v);
        // Nedenler uzun olabilir; toast kısa kalır, tamamı doğrulama kutusunda / Hata Detayı'nda
        if (!v.isValid) {
          this.#toast.showToast(v.result === 'ServiceError' ? 'Doğrulanmadı' : 'Aktarılmadı',
            this.errorsInTab() ? 'Ayrıntılar Hata Detayı sekmesinde.' : 'Ayrıntılar doğrulama sonucunda.',
            v.result === 'ServiceError' ? 'warning' : 'error');
        }
      },
      error: (err: HttpErrorResponse) => {
        // 504 / bağlantı kopması: istek ara katmandaki (route / proxy) zaman aşımına takıldı
        const timedOut = err?.status === 504 || err?.status === 0;
        this.validationError.set(timedOut
          ? 'Doğrulama uzun sürdü, sonuç alınamadı. Daha sonra tekrar deneyin.'
          : incomingErrorMessage(err, 'Doğrulama yapılamadı.'));
        this.validating.set(false);
      }
    });
  }

  trackAttempt(a: AtlasTransferAttempt): string {
    return `${a.packageId}-${a.attemptNo}`;
  }
}
