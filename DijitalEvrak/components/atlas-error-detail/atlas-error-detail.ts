import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FlexiToastService } from 'flexi-toast';
import { Subscription } from 'rxjs';
import {
  AtlasEypValidation,
  AtlasTransferAttempt,
  AtlasTransferDocument,
  AtlasTransferService,
  utc
} from '../../src/services/atlas-transfer';
import { incomingErrorMessage } from '../../src/services/incomingdocument';
import { PublishStatusEnum, PublishStatusLabels } from '../../src/models/publishstatus.model';

/** Hata Detayı'nda Aktarım Hatalı yerine gösterilen kısa durum. */
export const ATLAS_NOT_TRANSFERRED = 'Aktarılmadı';

/**
 * Metni panoya kopyalar. navigator.clipboard yalnızca güvenli bağlamda (https / localhost) var;
 * yoksa gizli textarea ile execCommand('copy') denenir.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* aşağıdaki yönteme düşülür */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/** Denemenin ortamı ve hata türü (tabloda ayrı sütunlar). */
function attemptKind(a: AtlasTransferAttempt): { env: string; result: string; tone: 'ok' | 'error' | 'warn' } {
  const env = a.isTest ? 'Test' : 'Canlı';
  if (a.isSuccess) return { env, result: a.isTest ? 'Uygun' : 'Başarılı', tone: 'ok' };
  return a.isPermanentFailure
    ? { env, result: 'Kalıcı', tone: 'error' }
    : { env, result: 'Geçici', tone: 'warn' };
}

/**
 * Atlas aktarım hatalarının tam metni: Yayınla'nın reddedilme nedeni, Atlas'ta Doğrula'nın
 * nedenleri, etkin paketin son hatası ve deneme geçmişi. Metinler kırpılmaz, satır kaydırılır;
 * her birinin ve tümünün kopyalanabilmesi, hatanın olduğu gibi iletilebilmesi içindir.
 * Evrak Kayıt'ın Hata Detayı sekmesinde ve Atlas Aktarım listelerinin penceresinde kullanılır.
 * Stiller ae-* (atlas-error-detail.css).
 */
@Component({
  selector: 'app-atlas-error-detail',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './atlas-error-detail.html',
  styleUrl: './atlas-error-detail.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
})
export class AtlasErrorDetail {
  readonly #service = inject(AtlasTransferService);
  readonly #toast = inject(FlexiToastService);

  readonly documentId = input<string | null>(null);
  /** Son Atlas'ta Doğrula sonucu (kaydedilmez; çağıran ekran tutar). */
  readonly validation = input<AtlasEypValidation | null>(null);
  /** Yayınla isteği sıraya alınmadan reddedildiyse backend'in nedeni. */
  readonly publishRejection = input<string | null>(null);
  /** Değiştikçe veri yeniden okunur (ör. evrakın yayın durumu değişti). */
  readonly reloadKey = input<unknown>(null);

  readonly detail = signal<AtlasTransferDocument | null>(null);
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);

  readonly utc = utc;
  readonly kind = attemptKind;

  readonly status = computed<PublishStatusEnum>(() =>
    (this.detail()?.status as PublishStatusEnum | null) || PublishStatusEnum.Yayinlanmadi);
  readonly statusLabel = computed(() => this.status() === PublishStatusEnum.AktarimHatali
    ? ATLAS_NOT_TRANSFERRED
    : PublishStatusLabels[this.status()] ?? 'Bilinmiyor');
  readonly statusTone = computed(() => {
    switch (this.status()) {
      case PublishStatusEnum.AktarimHatali: return 'error';
      case PublishStatusEnum.Yayinlandi: return 'ok';
      case PublishStatusEnum.AktarimSirasinda:
      case PublishStatusEnum.Aktariliyor: return 'info';
      default: return 'muted';
    }
  });

  readonly activePackage = computed(() => this.detail()?.packages.find(p => p.isActive) ?? null);
  readonly lastError = computed(() => this.activePackage()?.lastError ?? null);
  readonly validationErrors = computed(() => {
    const v = this.validation();
    return v && !v.isValid ? v.errors : [];
  });
  readonly validationFailed = computed(() => {
    const v = this.validation();
    return !!v && !v.isValid;
  });
  readonly failedAttempts = computed(() => this.detail()?.attempts ?? []);
  readonly hasAnything = computed(() =>
    !!this.publishRejection() || this.validationFailed() || !!this.lastError() || this.failedAttempts().length > 0);

  #sub?: Subscription;

  constructor() {
    effect(() => {
      const id = this.documentId();
      this.reloadKey();
      untracked(() => {
        if (!id) {
          this.detail.set(null);
          return;
        }
        this.load();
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

  async copy(text: string | null | undefined): Promise<void> {
    if (!text) return;
    const ok = await copyToClipboard(text);
    this.#toast.showToast(ok ? 'Kopyalandı' : 'Kopyalanamadı',
      ok ? 'Hata metni panoya kopyalandı.' : 'Metni seçip elle kopyalayın.', ok ? 'success' : 'warning');
  }

  /** Ekrandaki tüm hata bilgisi tek metin olarak (iletmek için). */
  copyAll(): void {
    const d = this.detail();
    const lines: string[] = [];
    lines.push(`Evrak: ${d?.qrCode || this.validation()?.qrCode || this.documentId() || '-'}`);
    if (d) lines.push(`Durum: ${this.statusLabel()}${d.statusUpdatedAt ? ' (' + this.#fmt(d.statusUpdatedAt) + ')' : ''}`);

    const rejection = this.publishRejection();
    if (rejection) lines.push('', 'Yayınla reddedildi:', rejection);

    const v = this.validation();
    if (v && !v.isValid) {
      lines.push('', `Atlas'ta Doğrula (${v.result}, ${this.#fmt(v.checkedAt)}):`);
      lines.push(...(v.errors.length ? v.errors.map(e => '- ' + e) : ['- Neden bildirilmedi.']));
    }

    const last = this.lastError();
    if (last) lines.push('', 'Son hata:', last);

    const attempts = this.failedAttempts();
    if (attempts.length) {
      lines.push('', 'Deneme geçmişi:');
      for (const a of attempts) {
        const k = attemptKind(a);
        lines.push(`- ${this.#fmt(a.attemptedAt)} | ${a.attemptNo}. deneme | ${k.env} | ${k.result}`
          + (a.error ? ` | ${a.error}` : a.atlasReferenceId ? ` | Atlas belge no: ${a.atlasReferenceId}` : ''));
      }
    }
    void this.copy(lines.join('\n'));
  }

  trackAttempt(a: AtlasTransferAttempt): string {
    return `${a.packageId}-${a.attemptNo}`;
  }

  #fmt(value: string | null | undefined): string {
    const d = utc(value);
    return d ? d.toLocaleString('tr-TR') : '-';
  }
}
