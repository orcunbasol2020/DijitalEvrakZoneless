import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, computed, inject, OnInit, OnDestroy, signal, ViewChild, ViewEncapsulation } from '@angular/core';
import GenericModel from '../../../components/generic-model/generic-model';
import { CommonModule } from '@angular/common';
import { FlexiToastService } from 'flexi-toast';
import { Router, RouterModule } from '@angular/router';
import { IncomingDocumentService } from '../../services/incomingdocument';
import { Common } from '../../services/common';
import { QrDocumentLookup, QrLookupStep } from '../../services/qr-document-lookup';
import { ScanPoolPullModal } from '../../../components/scan-pool-pull-modal/scan-pool-pull-modal';
import { ScanInfoModal } from '../../../components/scan-info-modal/scan-info-modal';
import { documentYearOptions, isValidDocumentNo, normalizeDocumentNo, withDocumentYear } from '../../utils/document-number';

type ScanResult = { code: string; kind: 'invalid' | 'notfound' | 'notscanned' };

@Component({
  imports: [
    GenericModel,
    CommonModule,
    RouterModule,
    ScanPoolPullModal,
    ScanInfoModal
  ],
  templateUrl: './qrokut.html',
  // Görsel dil Ön Kayıt / Giden Evrak Teslim Al ekranlarıyla aynı; ortak zm-*
  // sınıfları zimmet.css'ten, durum şeridi (ok-status) onkayit.css'ten gelir;
  // ön kaydı olmayan numaranın aksiyon kartı (qk-*) bu ekrana özgüdür.
  styleUrls: ['../gidenevrak/zimmet/zimmet.css', '../onkayit/onkayit.css', './qrokut.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class Qrokut implements OnInit, AfterViewInit, OnDestroy {
  @ViewChild('qrInput') qrInput?: ElementRef<HTMLInputElement>;
  // QR okutma alanı odaktayken "Okumaya Hazır" durumunu gösterir.
  qrActive = false;
  // Sorgu sürerken tekrar okutma yok sayılır ve spinner gösterilir.
  readonly loading = signal(false);
  // Son okutulan numara ve yönlendirme yapılamadıysa nedeni.
  readonly lastCode = signal<string | null>(null);
  readonly lastResult = signal<ScanResult | null>(null);
  private incomingDocumentService = inject(IncomingDocumentService);
  readonly #toast = inject(FlexiToastService);
  private readonly router = inject(Router);
  private readonly common = inject(Common);
  private cdr = inject(ChangeDetectorRef);
  private buffer: string = '';
  private keydownHandler: any;

  private readonly lookup = inject(QrDocumentLookup);

  // Dosyası olmayan evrakla (ön kayıtta) kayda geçmek ve ön kaydı olmayan numarayla ön kayıt açmak
  // yalnızca evrak kayıt yetkisi olan rollere açıktır (bkz. UPLOAD_DOCUMENT_ROLES)
  readonly canUploadDocument = computed(() => this.lookup.canRegister());

  // ---- Ön kaydı olmayan numara ----
  // Havuzda taranmış belge de yoksa evrak kayıt yetkilisi için numarayla ön kayıt kendiliğinden açılır
  // (bkz. QrDocumentLookup). Ön kayıt açılamazsa sonuç alanındaki buton ile yeniden denenir.
  readonly creating = signal(false);

  async createPreRegistration(): Promise<void> {
    const code = this.lastResult()?.kind === 'notfound' ? this.lastResult()!.code : null;
    if (!code || this.loading() || this.creating() || !this.canUploadDocument()) return;

    this.creating.set(true);
    const created = await this.lookup.preRegister(code);
    this.creating.set(false);
    this.cdr.markForCheck();
    if (created) this.openEvrakKayit(code, true);
  }

  // QR ile bulunan evrak için kayıt ekranı (evrak qrCode ile yeniden yüklenir). noFile: dosyasız evrak; Evrak Kayıt
  // açılınca boş Evrak Türü (Yazı) ve Belge Tarihi (bugün) doldurulur
  private openEvrakKayit(code: string, noFile = false): void {
    this.loading.set(false);
    if (noFile) this.incomingDocumentService.requestNoFileDefaults();
    this.incomingDocumentService.setSelectedIncomingDocument(code);
    this.incomingDocumentService.setIncomingDocumentUpdateType("2");
    this.router.navigate(['/evrakkayit']);
  }

  ngOnInit() {
    this.keydownHandler = (e: KeyboardEvent) => {
      this.handleKeydown(e);
    };
    // sadece bu component çalışırken aktif
    window.addEventListener('keydown', this.keydownHandler);
  }

  ngAfterViewInit(): void {
    this.focusQrInputSoon();
  }

  // başka componentlere geçince listener kaldırılır
  ngOnDestroy() {
    window.removeEventListener('keydown', this.keydownHandler);
  }

  // Odak bir form alanındayken (QR alanının kendisi dahil) tuşlar tampona
  // alınmaz; alan kendi keydown olayıyla Enter'ı işler.
  private handleKeydown(e: KeyboardEvent) {
    // Taranandan Çek / bilgi penceresi açıkken okuyucu tamponu devre dışıdır
    if (this.scanPullCode() || this.infoOpen()) return;

    const target = e.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;

    if (e.key === 'Enter') {
      this.redirectEvrakKayit(this.buffer.trim());
      this.buffer = '';
    } else if (e.key.length === 1) {
      this.buffer += e.key;
    }
  }

  focusQrInputSoon() {
    setTimeout(() => this.qrInput?.nativeElement.focus());
  }

  // ---- Elle girişte yıl kolaylığı ----
  // Yıl alanın solundaki seçimden gelir, kullanıcı yalnızca '/' sonrasını yazar. Okutulan / tamamı yazılan numara
  // '/' içerdiği için olduğu gibi aranır ve o sırada yıl seçimi gizlenir. Seçim sayfada korunur.
  readonly yearOptions = documentYearOptions();
  readonly numberYear = signal(this.yearOptions[0]);
  /** Alandaki yazı (yalnızca yıl seçiminin görünürlüğü için) */
  readonly qrTyped = signal('');
  readonly qrHasYear = computed(() => this.qrTyped().includes('/'));

  setNumberYear(year: number | string) {
    this.numberYear.set(Number(year));
    this.focusQrInputSoon();
  }

  // Okuyucu '/' yerine '.' gönderse bile alanda anında '/' görünür.
  onQrInput(event: Event) {
    const input = event.target as HTMLInputElement;
    const normalized = normalizeDocumentNo(input.value);
    if (normalized !== input.value) {
      const caret = input.selectionStart;
      input.value = normalized;
      input.setSelectionRange(caret, caret);
    }
    this.qrTyped.set(input.value);
  }

  // QR alanına yazıp / okutup Enter'a basılınca çalışır; alan temizlenir.
  onQrKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter') return;
    event.preventDefault();

    const input = event.target as HTMLInputElement;
    const value = withDocumentYear(input.value, this.numberYear());
    if (!value) return;

    this.redirectEvrakKayit(value);
    input.value = '';
    this.qrTyped.set('');
  }

  reset() {
    this.lastCode.set(null);
    this.lastResult.set(null);
    this.buffer = '';
    this.focusQrInputSoon();
  }

  // QR okunduğunda numara QrDocumentLookup kurallarıyla aranır (havuz, otomatik ön kayıt, belgesiz kayıt);
  // Evrak Kayıt'a geçilemiyorsa nedeni sol panelde gösterilir.
  async redirectEvrakKayit(result: string) {
    if (this.loading() || this.creating()) return;
    result = normalizeDocumentNo(result);

    if (!result) {
      this.#toast.showToast(
        'Bilgi',
        'Lütfen QR Kodu Okutunuz veya Belge Numarasını Girerek Enter Tuşuna Basınız.',
        'warning'
      );
      return;
    }

    this.lastCode.set(result);

    // Evrak numarası yıl + '/' ile başlar (ör. 2026/12345678); başka barkod ya da hatalı giriş aranmaz,
    // sonuç alanında bilgi kutusu gösterilir
    if (!isValidDocumentNo(result)) {
      this.lastResult.set({ code: result.length > 30 ? result.slice(0, 30) + '…' : result, kind: 'invalid' });
      this.cdr.markForCheck();
      this.focusQrInputSoon();
      return;
    }

    this.lastResult.set(null);
    this.loadingStep.set('search');
    this.loading.set(true);
    // QR okuyucu native window 'keydown' olayı üzerinden tetiklendiğinde OnPush
    // bileşen otomatik işaretlenmiyor; spinner'ın hemen görünmesi için elle bildirilir.
    this.cdr.markForCheck();

    const outcome = await this.lookup.resolve(result, step => {
      this.loadingStep.set(step);
      this.cdr.markForCheck();
    });

    switch (outcome.kind) {
      case 'open':
        this.openEvrakKayit(result, outcome.noFile);
        return;
      case 'choose-scan':
        this.scanPullCode.set(result);
        break;
      case 'not-found':
      case 'create-failed':
        this.lastResult.set({ code: result, kind: 'notfound' });
        if (outcome.kind === 'not-found') {
          this.#toast.showToast('Evrak ön kaydı bulunamadı', 'Girilen numaraya ait evrak ön kaydı bulunamadı.', 'error');
        }
        break;
      case 'not-scanned':
        this.lastResult.set({ code: result, kind: 'notscanned' });
        this.#toast.showToast(
          "Belge henüz taranmamış",
          "Tarama işlemi tamamlandıktan sonra belge kayıt ekranına geçiş yapabilirsiniz."
        );
        break;
    }
    this.finishLoading();
  }

  // ---- Taranan belge havuzu ----
  // Okutulan numaranın birden fazla taraması varsa Taranandan Çek penceresi açılır, kullanıcı önizleyip seçer.
  readonly scanPullCode = signal<string | null>(null);
  readonly infoOpen = signal(false);
  readonly currentUserId = computed(() => this.common.user()?.id);
  // Yükleme göstergesinin metni: evrak aranıyor / taranmış belge aktarılıyor
  readonly loadingStep = signal<QrLookupStep>('search');

  onScanPulled(code: string): void {
    this.scanPullCode.set(null);
    this.#toast.showToast('Başarılı', `Taranmış belge ${code} numaralı evraka bağlandı.`, 'success');
    this.openEvrakKayit(code);
  }

  closeScanPull(): void {
    this.scanPullCode.set(null);
    this.focusQrInputSoon();
  }

  private finishLoading() {
    this.loading.set(false);
    this.cdr.markForCheck();
    this.focusQrInputSoon();
  }
}
