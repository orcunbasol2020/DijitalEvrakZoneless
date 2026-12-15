import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, computed, inject, OnInit, OnDestroy, signal, ViewChild, ViewEncapsulation } from '@angular/core';
import GenericModel from '../../../components/generic-model/generic-model';
import { CommonModule } from '@angular/common';
import { FlexiToastService } from 'flexi-toast';
import { Router, RouterModule } from '@angular/router';
import { IncomingDocumentService } from '../../services/incomingdocument';
import { IncomingDocumentModel } from '../../models/incoming-document/incoming-document.model';
import { RoleService } from '../../services/role-service';
import { Common } from '../../services/common';
import { UPLOAD_DOCUMENT_ROLES, UploadDocumentModal } from '../../../components/upload-document-modal/upload-document-modal';
import { DocumentUploadFlow } from '../../services/document-upload-flow';
import { INCOMING_STATUS_ON_KAYIT } from '../../services/incomingdocument';
import { ScannedDocumentService, scanPoolErrorMessage } from '../../services/scanneddocument';
import { ScanFileModel } from '../../models/scanneddocument.model';
import { ScanPoolPullModal } from '../../../components/scan-pool-pull-modal/scan-pool-pull-modal';
import { ScanInfoModal } from '../../../components/scan-info-modal/scan-info-modal';
import { catchError, firstValueFrom, of, throwError } from 'rxjs';
import { documentYearOptions, isValidDocumentNo, normalizeDocumentNo, withDocumentYear } from '../../utils/document-number';
import { IncomingDocumentPreRegisterModel } from '../../models/incoming-document/incomingdocument-pregister.model';

type ScanResult = { code: string; kind: 'invalid' | 'notfound' | 'notscanned' };

@Component({
  imports: [
    GenericModel,
    CommonModule,
    RouterModule,
    UploadDocumentModal,
    ScanPoolPullModal,
    ScanInfoModal
  ],
  templateUrl: './qrokut.html',
  // Görsel dil Ön Kayıt / Giden Evrak Teslim Al ekranlarıyla aynı; ortak zm-*
  // sınıfları zimmet.css'ten, durum şeridi (ok-status) onkayit.css'ten gelir;
  // taranmamış evrak aksiyon kartları (qk-*) bu ekrana özgüdür.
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
  // Taranmamış sonuçta bulunan evrak; "Belge Yükle" için saklanır
  readonly lastDoc = signal<IncomingDocumentModel | null>(null);

  private incomingDocumentService = inject(IncomingDocumentService);
  readonly #toast = inject(FlexiToastService);
  private readonly router = inject(Router);
  private readonly roleService = inject(RoleService);
  private readonly common = inject(Common);
  private readonly uploadFlow = inject(DocumentUploadFlow);
  private readonly scannedDocumentService = inject(ScannedDocumentService);
  private cdr = inject(ChangeDetectorRef);
  private buffer: string = '';
  private keydownHandler: any;

  // Taranmamış evrakta belge yükleme / belge yüklemeden kayda geçme yalnızca evrak
  // kayıt yetkisi olan rollere açıktır (bkz. UPLOAD_DOCUMENT_ROLES)
  readonly canUploadDocument = computed(() => this.roleService.hasAny(UPLOAD_DOCUMENT_ROLES));

  // ---- Taranmamış evrak aksiyonları ----
  // Belge yüklemek zorunlu değildir: kullanıcı dosyayı yükleyip ya da yüklemeden
  // Evrak Kayıt ekranına geçebilir; dosya sonradan da eklenebilir.
  readonly uploadDoc = signal<IncomingDocumentModel | null>(null);
  readonly uploadLoading = signal(false);

  private get canActOnUnscanned(): boolean {
    return !!this.lastDoc() && this.canUploadDocument() && this.lastResult()?.kind === 'notscanned';
  }

  openUpload(): void {
    if (!this.canActOnUnscanned) return;
    this.uploadDoc.set(this.lastDoc());
  }

  // Belge olmadan kayda geç: dosya yüklenmeden Evrak Kayıt açılır
  proceedWithoutFile(): void {
    const code = this.lastResult()?.code;
    if (!this.canActOnUnscanned || !code) return;
    // Belgesiz kayıtta Evrak Türü Yazı, Belge Tarihi bugün gelir (alanlar boşsa)
    this.incomingDocumentService.requestNoFileDefaults();
    this.openEvrakKayit(code);
  }

  closeUpload(): void {
    if (this.uploadLoading()) return;
    this.uploadDoc.set(null);
    this.focusQrInputSoon();
  }

  confirmUpload(file: File): void {
    const source = this.uploadDoc();
    const code = this.lastResult()?.code;
    if (!source?.id || !code || this.uploadLoading()) return;

    const userId = this.common.user()?.id;
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return;
    }

    // Akış: yükle -> evrak Kayıt Tamamlandı -> zimmet yükleyene Devir -> Evrak Kayıt ekranı
    this.uploadLoading.set(true);
    this.uploadFlow.run(source.id, file, userId).subscribe({
      next: (result) => {
        this.uploadLoading.set(false);
        this.uploadDoc.set(null);

        if (result.transferFailed) {
          this.#toast.showToast(
            'Zimmet devri yapılamadı',
            'Belge yüklendi ve evrak kaydı oluşturuldu ancak zimmet devredilemedi. Zimmet ekranından devir yapabilirsiniz.',
            'warning'
          );
        } else {
          this.#toast.showToast('Başarılı', 'Belge yüklendi, evrak kaydı oluşturuldu ve zimmet üzerinize geçti.', 'success');
        }

        this.openEvrakKayit(code);
      },
      error: () => {
        this.uploadLoading.set(false);
        this.cdr.markForCheck();
        this.#toast.showToast('Hata', 'Belge yüklenemedi ya da evrak kaydı güncellenemedi.', 'error');
      }
    });
  }

  // ---- Ön kaydı olmayan numara ----
  // Evrak kayıt yetkilisi isterse numarayla ön kayıt açar (Ön Kayıt ekranındaki gibi, zimmet kendisine);
  // numara yeniden aranır ve taranmamış evrak seçenekleri (Belge Yükle / Belge Yüklemeden Kayda Geç) gelir.
  readonly creating = signal(false);

  createPreRegistration(): void {
    const code = this.lastResult()?.kind === 'notfound' ? this.lastResult()!.code : null;
    if (!code || !this.canUploadDocument() || this.creating() || this.loading()) return;

    const userId = this.common.user()?.id;
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return;
    }

    const model: IncomingDocumentPreRegisterModel = {
      id: code,
      qrCode: code,
      userId,
      createdUserId: userId,
      userType: 1,
      documentDirection: 1,
      isDeleted: false,
      createdDate: new Date()
    };

    this.creating.set(true);
    this.incomingDocumentService.createIncomingDocumentPreRegister(model).subscribe({
      next: () => {
        this.creating.set(false);
        this.#toast.showToast('Başarılı', `${code} numaralı evrakın ön kaydı oluşturuldu.`, 'success');
        this.redirectEvrakKayit(code, true);
      },
      error: () => {
        this.creating.set(false);
        this.cdr.markForCheck();
        this.#toast.showToast('Hata', 'Evrak kaydı oluşturulamadı.', 'error');
      }
    });
  }

  // QR ile bulunan evrak için kayıt ekranı (evrak qrCode ile yeniden yüklenir)
  private openEvrakKayit(code: string): void {
    this.loading.set(false);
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
    // Belge Yükle / Taranandan Çek penceresi açıkken okuyucu tamponu devre dışıdır
    if (this.uploadDoc() || this.scanPullCode() || this.infoOpen()) return;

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
    this.lastDoc.set(null);
    this.buffer = '';
    this.focusQrInputSoon();
  }

  // QR okunduğunda: evrak ön kayıtta (durum 1) değilse doğrudan kayıt ekranına
  // geçilir; ön kayıttaysa belge dosyası kontrol edilir, dosya varsa kayda geçilir,
  // yoksa neden geçilemediği ve seçenekler sol panelde gösterilir.
  // afterCreate: ön kayıt bu ekranda yeni açıldı; "taranmamış" bildirimi ön kayıt bildiriminin üstüne çıkmaz
  redirectEvrakKayit(result: string, afterCreate = false) {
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
    this.lastDoc.set(null);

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

    // Havuz araması evrak sorgusuyla aynı anda başlatılır (sırayla beklenmez); sonucu yalnızca
    // evrakın dosyası yoksa kullanılır.
    const poolSearch = this.searchScanPool(result);

    this.incomingDocumentService.GetByQrCode(result).pipe(
      // Numaraya ait evrak yoksa (404) taranan belge havuzuna yine bakılır
      catchError(err => err?.status === 404 ? of(null) : throwError(() => err))
    ).subscribe({
      next: async (doc: IncomingDocumentModel | null) => {
        // Dosyası olmayan (ya da hiç olmayan) evrakın taranmış belgesi havuzda bekliyor olabilir.
        // Tek tarama varsa onay sorulmadan evraka bağlanır ve Evrak Kayıt açılır; aynı evrak birden
        // fazla taranmışsa hangisinin bağlanacağını kullanıcı seçer (otomatik seçilmez).
        if (!doc?.documentName) {
          const files = await poolSearch;
          if (files.length > 1) {
            this.scanPullCode.set(result);
            this.finishLoading();
            return;
          }
          if (files.length === 1 && await this.transferFromScanPool(files[0], result)) {
            this.openEvrakKayit(result);
            return;
          }
          // Aktarım yapılamadıysa (hata gösterildi) eski akışla devam edilir
          this.loadingStep.set('search');
        }

        if (!doc) {
          this.lastResult.set({ code: result, kind: 'notfound' });
          this.#toast.showToast(
            'Evrak ön kaydı bulunamadı',
            'Girilen numaraya ait evrak ön kaydı bulunamadı.',
            'error'
          );
          this.finishLoading();
          return;
        }

        // Ön kayıt dışındaki evrak dosyası olsun olmasın doğrudan açılır
        if (doc.status !== INCOMING_STATUS_ON_KAYIT) {
          this.openEvrakKayit(result);
          return;
        }

        if (!doc.documentName) {
          this.lastDoc.set(doc);
          this.lastResult.set({ code: result, kind: 'notscanned' });
          if (!afterCreate) this.#toast.showToast(
            "Belge henüz taranmamış",
            this.canUploadDocument()
              ? "Belgeyi yükleyerek ya da yüklemeden evrak kaydına geçebilirsiniz."
              : "Tarama işlemi tamamlandıktan sonra belge kayıt ekranına geçiş yapabilirsiniz."
          );
          this.finishLoading();
          return;
        }

        this.openEvrakKayit(result);
      },
      error: () => {
        this.#toast.showToast('Hata', 'Evrak sorgulanamadı.', 'error');
        this.finishLoading();
      }
    });
  }

  // ---- Taranan belge havuzu ----
  // Taranan belgeler artık evraka kendiliğinden bağlanmaz; Taranan Belge API havuzunda bekler.
  // Okutulan numaranın tek taraması varsa doğrudan bağlanır; birden fazla taraması varsa
  // Taranandan Çek penceresi açılır, kullanıcı önizleyip seçer.
  readonly scanPullCode = signal<string | null>(null);
  readonly infoOpen = signal(false);
  readonly currentUserId = computed(() => this.common.user()?.id);
  // Yükleme göstergesinin metni: evrak aranıyor / taranmış belge aktarılıyor
  readonly loadingStep = signal<'search' | 'transfer'>('search');

  private async searchScanPool(code: string): Promise<ScanFileModel[]> {
    try {
      return await firstValueFrom(this.scannedDocumentService.searchScanPool(code)) ?? [];
    } catch (err) {
      // Tarama servisine ulaşılamazsa eski akışla (taranmamış / bulunamadı) devam edilir
      console.error('Taranan belge havuzu aranamadı:', err);
      return [];
    }
  }

  private async transferFromScanPool(file: ScanFileModel, code: string): Promise<boolean> {
    const userId = this.currentUserId();
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return false;
    }

    this.loadingStep.set('transfer');
    this.cdr.markForCheck();
    try {
      // Belge havuzdan alınıp evrak takibe kopyalanır; numarada evrak yoksa backend yeni gelen evrak açar
      await firstValueFrom(this.scannedDocumentService.transferScannedDocument(file.source, file.fileName, code, userId));
      return true;
    } catch (err) {
      console.error(err);
      this.#toast.showToast('Taranmış belge bağlanamadı', scanPoolErrorMessage(err), 'error');
      return false;
    }
  }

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
