import { ExternalInstitutionId, toDepartmentId, toExternalInstitutionId } from '../../../models/ids';
import { ChangeDetectionStrategy, Component, ViewEncapsulation, OnInit, inject, computed, signal, ElementRef, ViewChild } from '@angular/core';
import GenericModel from '../../../../components/generic-model/generic-model';
import { FlexiGridModule } from 'flexi-grid';
import { RouterLink } from '@angular/router';
import { FormsModule, ReactiveFormsModule, FormControl } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { SimpleAutocompleteComponent } from '../../simpleautocomplete/simpleautocomplete';
import { ExternalInstitution, ExternalInstitutionModel, ExternalInstitutionType, INSTITUTION_MIN_SEARCH, institutionSearch } from '../../../services/external-institution';
import { EnvelopeService } from '../../../services/envelope';
import { FlexiToastService } from 'flexi-toast';
import { EnvelopeModel, EnvelopeStatus, EnvelopeTargetKind, EnvelopeTargetKindIcons, envelopeTargetKind, envelopeTargetName, isEnvelopeClosed } from '../../../models/envelope.model';
import { Common } from '../../../services/common';
import { ChangeDetectorRef } from '@angular/core';
import { PrintPreview } from '../../printpreview/printpreview';
import { create as createQr } from 'qrcode';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { EnvelopeDocumentService } from '../../../services/envelopedocument';
import { EnvelopeDocumentModel } from '../../../models/envelopedocument.model';
import { firstValueFrom } from 'rxjs';
import { DepartmentScopeService } from '../../../services/department-scope';
import { EnvelopeLabelComponent } from '../envelope-label/envelope-label';
import { RoleService } from '../../../services/role-service';
import { OutgoingDocumentService } from '../../../services/outgoingdocument';
import { OutgoingDocumentAllocation } from '../../../services/outgoingdocumentallocation';
import { AllocationStatusEnum } from '../../../models/allocationstatus.model';
import { OutgoingDocumentModel, OutgoingDocumentStatus, OutgoingDocumentStatusBadgeClass } from '../../../models/outgoingdocument.model';
import { Department, DepartmentModel } from '../../../services/department';
import { DocumentTypeEnum, DocumentTypeLabels } from '../../../models/documenttype.model';
import { SecurityDegreeEnum, SecurityDegreeLabels } from '../../../models/securitydegree.model';
import { UrgencyDegreeEnum, UrgencyDegreeLabels } from '../../../models/urgencydegree.model';
import { actionRequiredLabel, actionRequiredOptions } from '../../../models/actionrequired.model';

// Evrak bilgisi popup'ının görünüm modeli: üstte konu + durum/tür/tarih,
// altta sade etiket-değer listesi.
interface DocumentDetailView {
  subject: string;
  hasSubject: boolean;
  statusLabel: string;
  statusClass: string;
  typeLabel: string;
  dateLabel: string;
  rows: { label: string; value: string }[];
  // Yalnızca kullanıcının kendi manuel eklediği (source 1) evraklar düzenlenebilir.
  canEdit: boolean;
}

// Popup içindeki düzenleme formu; select alanları [ngValue] ile sayı/boolean tipini korur.
interface DocumentEditForm {
  originalDocumentNumber: string;
  documentDate: string;
  subject: string;
  type: number;
  securityDegree: number;
  urgencyDegree: number;
  actionRequired: boolean | null;
  externalInstitutionId: ExternalInstitutionId | null;
}

/** Gideceği yer seçeneği: birim ya da misyon / dış kurum (ikisinin de kimliği sayı) */
type TargetOption = { id: number; name: string };

/** TSC termal etiket yazıcısındaki zarf etiketi: 100 × 100 mm, kare */
const TSC_LABEL_WIDTH_MM = 100;
const TSC_LABEL_HEIGHT_MM = 100;
/** Etiket kenarından içeriğe boşluk (mm) */
const TSC_PADDING_MM = 3;
/** QR kenarı için üst sınır (mm); gerçek kenar yazıcı noktasına oturacak şekilde aşağı yuvarlanır */
const TSC_QR_MAX_MM = 23.4;
/** TSC 203 dpi: bir yazıcı noktası 0,125 mm. Çizgi ve QR modülleri bunun katı olunca kesik/dalgalı çıkmaz */
const TSC_DOT_MM = 0.125;

/** Etiket önizlemesindeki Ayarlar: uzun ad/adres sığsın diye alıcı başlığı, gönderen ve yazı boyları değiştirilebilir */
interface LabelPrintSettings {
  showReceiverTitle: boolean;
  showSender: boolean;
  /** Alıcı adı (pt) */
  nameSize: number;
  /** Alıcı adresi (pt) */
  addressSize: number;
  /** "Gönderen:" başlığı (pt) */
  senderTitleSize: number;
  /** Gönderen bilgisi: Dışişleri Bakanlığı / Birim (pt) */
  senderSize: number;
}
type LabelFontKey = 'nameSize' | 'addressSize' | 'senderTitleSize' | 'senderSize';
const DEFAULT_LABEL_PRINT_SETTINGS: LabelPrintSettings = {
  showReceiverTitle: true, showSender: true, nameSize: 15, addressSize: 13, senderTitleSize: 7, senderSize: 9
};
/** Yazı boyu ayarının sınırları (pt); gönderen küçük yazı olduğu için alt sınırı daha düşük */
const LABEL_FONT_LIMITS: Record<LabelFontKey, { min: number; max: number }> = {
  nameSize: { min: 8, max: 22 },
  addressSize: { min: 8, max: 22 },
  senderTitleSize: { min: 6, max: 14 },
  senderSize: { min: 6, max: 14 }
};
const LABEL_FONT_STEP_PT = 1;

@Component({
  standalone: true,
  imports: [
    GenericModel,
    FlexiGridModule,
    FormsModule,
    ReactiveFormsModule,
    CommonModule,
    SimpleAutocompleteComponent,
    PrintPreview,
    EnvelopeLabelComponent
  ],
  templateUrl: './ticket.html',
  styleUrls: ['./ticket.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class Ticket implements OnInit {
  previewOpen = false;
  private envelopeService = inject(EnvelopeService);
  private envelopeDocumentService = inject(EnvelopeDocumentService);
  private outgoingDocumentService = inject(OutgoingDocumentService);
  private allocationService = inject(OutgoingDocumentAllocation);
  readonly #roleService = inject(RoleService);
  readonly #toast = inject(FlexiToastService);
  private externalInstitutionService = inject(ExternalInstitution);
  readonly #common = inject(Common);
  readonly #departmentScope = inject(DepartmentScopeService);
  readonly user = computed(() => this.#common.user());
  private cdr = inject(ChangeDetectorRef);

  // ---- Gideceği yer: Kurum İçi Birimler / Yabancı Misyonlar / Dış Kurumlar ----
  // Üç grup tek autocomplete'te sekmeyle değişir. Kurum içi birim seçilirse
  // zarfa targetDepartmentId, misyon ya da dış kurum seçilirse externalInstitutionId
  // yazılır. "Şahıs" türündeki (type 3) dış kurum kayıtları zarf hedefi olamaz.
  readonly targetKinds: EnvelopeTargetKind[] = ['department', 'mission', 'external'];
  readonly targetKindIcons = EnvelopeTargetKindIcons;
  // Sekme başlıkları (çoğul); tekil adlar EnvelopeTargetKindLabels'ta.
  readonly targetKindTabLabels: Record<EnvelopeTargetKind, string> = {
    department: 'Kurum İçi Birimler',
    mission: 'Yabancı Misyonlar',
    external: 'Dış Kurumlar'
  };
  // Varsayılan sekme Yabancı Misyonlar: kayıtların büyük çoğunluğu misyon
  // olduğundan mevcut iş akışı (eskiden tek liste) en az tıklamayla korunur.
  readonly targetKind = signal<EnvelopeTargetKind>('mission');
  targetControl = new FormControl<TargetOption | null>(null);

  // Autocomplete [options] her değişiklik algılamasında yeni dizi alırsa
  // yazılan metnin filtresi sıfırlanır; bu yüzden listeler yüklendiğinde bir kez
  // hesaplanıp sabit referans olarak tutulur. Evrak popup'larındaki "Nereye"
  // listeleri de aynı gruplardan (Yabancı Misyonlar / Dış Kurumlar) beslenir.
  // Misyonların tamamı (~840) yüklenir; dış kurumlar (~160.000) yalnızca aranır
  missionOptions: ExternalInstitutionModel[] = [];
  readonly institutionSearch = institutionSearch();
  readonly institutionMinSearch = INSTITUTION_MIN_SEARCH;

  /** Evrak formlarındaki "Nereye" listesinin dış kurumları: zarfın ve evrakın mevcut kurumu (misyon değilse) */
  get institutionOptions(): { id: ExternalInstitutionId; name: string }[] {
    const missions = new Set(this.missionOptions.map(m => m.id));
    const list = new Map<ExternalInstitutionId, string>();
    const add = (id?: ExternalInstitutionId | null, name?: string | null) => {
      if (id !== null && id !== undefined && !missions.has(id) && !list.has(id)) list.set(id, name || String(id));
    };
    add(this.previewEnvelope?.externalInstitutionId, this.previewEnvelope?.externalInstitutionName);
    add(this.documentDetailRaw?.externalInstitutonId, this.documentDetailRaw?.externalInstitutionName);
    return [...list].map(([id, name]) => ({ id, name }));
  }
  private static readonly EMPTY_OPTIONS: TargetOption[] = [];

  // ---- Süreç adımı: 1 Etiket Oluştur, 2 Evrak Ekle, 3 Yazdır ----
  get currentStep(): 1 | 2 | 3 {
    if (!this.previewEnvelope) return 1;
    return this.documents.length > 0 ? 3 : 2;
  }

  // Teslim edilmiş ya da kargoya verilmiş zarfa evrak eklenmez / çıkarılmaz;
  // okutma alanı kilitlenir.
  get isDelivered(): boolean {
    return isEnvelopeClosed(this.previewEnvelope?.status);
  }

  // Kilit mesajında "teslim edildi" yerine "kargoya verildi" demek için.
  get isShipped(): boolean {
    return this.previewEnvelope?.status === EnvelopeStatus.KargoyaVerildi;
  }

  // ---- Canlı etiket önizlemesi (form doldurulurken sağ panelde) ----
  get liveReceiverName(): string {
    return this.targetControl.value?.name ?? '';
  }

  // "Birim Adı" alanı hedef türüne göre adlandırılır: kurum içi birimde alt birim /
  // dikkatine bilgisi (isteğe bağlı), misyon ve dış kurumda alıcı birim ya da kişi
  // (giden evrak zimmet ekranındaki etiket bilgileriyle aynı ad).
  get unitNameLabel(): string {
    return this.targetKind() === 'department' ? 'Alt Birim / Dikkatine' : 'Alıcı Birim/Kişi';
  }

  get unitNamePlaceholder(): string {
    return this.targetKind() === 'department'
      ? 'Örn. Personel Şubesi (isteğe bağlı)'
      : 'Örn. Konsolosluk Şubesi';
  }

  // Misyon / dış kurum seçilince kayıtlı adres forma otomatik yazılır; kullanıcı
  // adresi elle değiştirmişse üzerine yazılmaz (yalnızca otomatik dolan değer değişir).
  private lastAutoAddress: string | null = null;

  private applyTargetAddress(target: TargetOption | null) {
    const current = (this.model.address ?? '').trim();
    const untouched = !current || current === this.lastAutoAddress;
    if (!untouched) return;

    let next = '';
    if (target && this.targetKind() !== 'department') {
      const pool = [...this.missionOptions, ...this.institutionSearch.options()];
      next = pool.find(i => i.id === target.id)?.address?.trim() ?? '';
    }
    this.model.address = next;
    this.lastAutoAddress = next || null;
  }

  get targetOptions(): TargetOption[] {
    switch (this.targetKind()) {
      case 'department':
        return this.departments ?? Ticket.EMPTY_OPTIONS;
      case 'mission':
        return this.missionOptions;
      default:
        // Arama sonuçları; misyonlar kendi sekmesinde
        return this.institutionSearch.options().filter(i => i.type !== ExternalInstitutionType.Misyon);
    }
  }

  get targetPlaceholder(): string {
    switch (this.targetKind()) {
      case 'department': return 'Birim seçiniz';
      case 'mission': return 'Misyon seçiniz';
      default: return 'Kurum adı ya da DETSİS no arayın';
    }
  }

  setTargetKind(kind: EnvelopeTargetKind) {
    if (this.targetKind() === kind) return;
    this.targetKind.set(kind);
    this.targetControl.setValue(null);
    this.cdr.markForCheck();
  }

  private subscribeTargetChanges() {
    this.targetControl.valueChanges.subscribe(value => {
      this.applyTargetAddress(value);
      // Canlı etiket önizlemesi (OnPush) seçimi hemen yansıtsın.
      this.cdr.markForCheck();
    });
  }

  // Zarf özeti / etiket için gideceği yerin adı, türü ve ikonu.
  targetNameOf(env: EnvelopeModel | null): string {
    return envelopeTargetName(env, this.departments ?? [], this.missionOptions);
  }

  targetKindOf(env: EnvelopeModel | null): EnvelopeTargetKind {
    // Misyon listesinde yoksa dış kurumdur
    const institutionType = env?.externalInstitutionId
      ? (this.missionOptions.some(i => i.id === env.externalInstitutionId) ? ExternalInstitutionType.Misyon : ExternalInstitutionType.Kurum)
      : null;
    return envelopeTargetKind(env, institutionType);
  }

  get previewTargetKind(): EnvelopeTargetKind {
    return this.targetKindOf(this.previewEnvelope);
  }

  // ---- Zarf bilgilerini düzenleme (yalnızca "Yeni Kayıt" durumunda) ----
  // Zarf henüz evrak birimine teslim edilmediyse etiketteki birim adı ve adres
  // sol panelden düzeltilebilir; sonraki durumlarda etiket basılmış sayılır.

  envelopeEditing = false;
  readonly envelopeSaving = signal(false);
  envelopeEditForm: { unitName: string; address: string } = { unitName: '', address: '' };

  get canEditEnvelope(): boolean {
    return this.previewEnvelope?.status === EnvelopeStatus.Yeni;
  }

  startEnvelopeEdit() {
    if (!this.previewEnvelope || !this.canEditEnvelope) return;
    this.envelopeEditForm = {
      unitName: this.previewEnvelope.unitName ?? '',
      address: this.previewEnvelope.address ?? ''
    };
    this.envelopeEditing = true;
  }

  cancelEnvelopeEdit() {
    if (this.envelopeSaving()) return;
    this.envelopeEditing = false;
  }

  async saveEnvelopeEdit() {
    const envelope = this.previewEnvelope;
    if (!envelope || !this.canEditEnvelope || this.envelopeSaving()) return;

    const unitName = this.envelopeEditForm.unitName.trim();
    const address = this.envelopeEditForm.address.trim();

    this.envelopeSaving.set(true);
    try {
      await firstValueFrom(
        this.envelopeService.updateEnvelope({ id: envelope.id, unitName, address })
      );

      // Sağdaki etiket önizlemesi de previewEnvelope'tan beslendiği için
      // yeni referans vererek her iki paneli birlikte tazeliyoruz.
      const updated = { ...envelope, unitName, address };
      this.previewEnvelope = updated;
      this.selectedEnvelope = updated;
      this.envelopeEditing = false;
      this.#toast.showToast('Bilgi', 'Zarf bilgileri güncellendi', 'success');
    } catch (err) {
      this.#toast.showToast('Hata', 'Zarf bilgileri güncellenemedi', 'error');
      console.error('Zarf güncelleme hatası:', err);
    } finally {
      this.envelopeSaving.set(false);
      this.cdr.markForCheck();
    }
  }

  @ViewChild('qrInput') qrInput!: ElementRef<HTMLInputElement>;
  documents: EnvelopeDocumentModel[] = [];
  selectedEnvelope: EnvelopeModel | null = null;
  // Zarflar listesinden "Detaya Git" ile gelindiğinde true olur;
  // yeni etiket oluşturma formu yerine mevcut zarfın özeti gösterilir.
  isViewMode = false;


  qrActive = false;      // QR okutma aktif mi

  // Evrak Ekle paneli göründüğü an imleç doğrudan QR alanında olsun diye
  // *ngIf render'ının tamamlanmasını bekleyip odaklanıyoruz.
  private focusQrInputSoon() {
    setTimeout(() => this.qrInput?.nativeElement.focus());
  }

  activateQr() {
    this.qrInput.nativeElement.focus();  // input’a odaklan
    this.qrActive = true;
    // sonra tekrar pasif yapmak 
    setTimeout(() => this.qrActive = false, 10000);
  }

  focusQrInput() {
    this.qrInput.nativeElement.focus();
    this.qrActive = true;

    // 3 saniye sonra aktifliği geri alabiliriz
    setTimeout(() => this.qrActive = false, 5000);
  }

  onQrKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      const qrValue = (event.target as HTMLInputElement).value.trim();
      if (!qrValue) return;

      // EnvelopeId zaten seçili veya başka bir değişkende tutuluyor olmalı
      const envelopeId = this.selectedEnvelope?.id;
      if (!envelopeId) {
        this.#toast.showToast('Uyarı', 'Önce bir zarf oluşturun ya da seçin', 'warning');
        return;
      }

      if (this.isDelivered) {
        this.#toast.showToast('Uyarı', 'Teslim edilmiş zarfa evrak eklenemez', 'warning');
        (event.target as HTMLInputElement).value = '';
        return;
      }

      this.addDocumentByQr(qrValue, envelopeId);

      // Inputu temizle
      (event.target as HTMLInputElement).value = '';
    }
  }

  loadingTable = false;

  loading = false;

  async addDocumentByQr(qrCode: string, envelopeId: string) {

    if (!envelopeId) {
      console.error("EnvelopeId yok, belge eklenemiyor!");
      return;
    }

    const createdUserId = this.user()?.id;
    if (!createdUserId) {
      this.#toast.showToast('Hata', 'Kullanıcı bilgisi alınamadı', 'error');
      return;
    }

    const alreadyAdded = this.documents.some(x => x.qrCode === qrCode);
    if (alreadyAdded) {
      this.#toast.showToast('Uyarı', 'Bu evrak zarfa daha önce eklenmiş', 'warning');
      return;
    }

    // Birim Evrak Sorumlusu: sadece kendi biriminin evrakını zarfa ekleyebilir;
    // girilen numaraya ait giden evrak yoksa manuel evrak ekleme popup'ı açılır.
    if (this.#roleService.hasBirimEvrakRole()) {
      await this.addDocumentByQrForBirimSorumlusu(qrCode, envelopeId, createdUserId);
      return;
    }

    try {
      this.loading = true;
      this.cdr.markForCheck();
      await this.attachToEnvelope(qrCode, envelopeId, createdUserId);
    } catch (error) {
      this.#toast.showToast('Hata', 'Evrak eklenemedi. QR kodu kontrol ediniz.', 'error');
      console.error("Evrak ekleme hatası:", error);
    } finally {
      this.loading = false;
      this.cdr.markForCheck(); // kritik satır
    }
  }

  private async addDocumentByQrForBirimSorumlusu(qrCode: string, envelopeId: string, createdUserId: string) {
    this.loading = true;
    this.cdr.markForCheck();

    try {
      const doc = await firstValueFrom(this.outgoingDocumentService.getByQrCode(qrCode));

      if (!doc) {
        this.openManualEntryModal(qrCode, envelopeId);
        return;
      }

      // Birim sorumlusu genel müdürlüğünün (kök + alt birimler) evrakını ekleyebilir
      if (!await firstValueFrom(this.#departmentScope.inScope$(doc.departmentId))) {
        this.#toast.showToast('Hata', 'Bu evrak biriminizin kapsamında değil, zarfa ekleyemezsiniz', 'error');
        return;
      }

      await this.attachToEnvelope(qrCode, envelopeId, createdUserId);
    } catch (err: any) {
      if (err?.status === 404) {
        this.openManualEntryModal(qrCode, envelopeId);
      } else {
        this.#toast.showToast('Hata', 'Evrak sorgulanamadı', 'error');
        console.error('Evrak sorgulama hatası:', err);
      }
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  // allocationStatus: mevcut bir evrak zarfa eklenirken Devir (zimmet ekleyene geçer);
  // manuel girişle o an oluşturulan evrakta İlk Kayıt (ilk zimmet kaydı).
  private async attachToEnvelope(
    qrCode: string,
    envelopeId: string,
    createdUserId: string,
    allocationStatus: AllocationStatusEnum = AllocationStatusEnum.Devir
  ) {
    const newEnvelopeDoc: EnvelopeDocumentModel = {
      id: '',
      envelopeId: envelopeId,
      documentId: '',
      qrCode: qrCode,
      createdUserId: createdUserId,
    };

    const createdDoc = await firstValueFrom(
      this.envelopeDocumentService.createEnvelopeDocument(newEnvelopeDoc)
    );

    const envelopeDoc: EnvelopeDocumentModel = createdDoc.data;
    // Liste yeni referansla güncellenir ve spinner hemen kapanır; aksi halde
    // OnPush görünüm, aşağıdaki zimmet aktarımı (ek iki istek) bitene kadar
    // eski listeyi ve "yükleniyor" durumunu gösteriyordu.
    // Evrak listede anında göründüğü için ayrıca başarı toast'ı gösterilmez.
    this.documents = [...this.documents, { ...envelopeDoc, createdDate: envelopeDoc.createdDate ?? new Date().toISOString() }];
    this.loading = false;
    this.cdr.markForCheck();
    this.focusQrInputSoon();

    // Zarfa eklenen evrakın zimmeti, ekleyen kullanıcıya geçer (arka planda).
    await this.allocateToCurrentUser(envelopeDoc, createdUserId, allocationStatus);
  }

  // Evrak zarfa eklendiği anda zimmet, işlemi yapan kullanıcının üzerine alınır.
  // Zimmetleme başarısız olsa bile evrak zarfta kalır; kullanıcı uyarı ile bilgilendirilir.
  private async allocateToCurrentUser(
    envelopeDoc: EnvelopeDocumentModel,
    userId: string,
    status: AllocationStatusEnum
  ) {
    try {
      // Create yanıtı documentId döndürmezse evrakın gerçek id'si QR koddan bulunur.
      let outgoingDocumentId = envelopeDoc.documentId;
      if (!outgoingDocumentId) {
        const doc = await firstValueFrom(this.outgoingDocumentService.getByQrCode(envelopeDoc.qrCode));
        outgoingDocumentId = doc?.id ?? '';
      }

      if (!outgoingDocumentId) {
        this.#toast.showToast('Uyarı', 'Evrak zarfa eklendi ancak zimmet aktarılamadı', 'warning');
        return;
      }

      // OutgoingDocumentAllocations.OutgoingDocumentId alanına EnvelopeDocuments kaydının
      // id'si değil, evrakın gerçek DocumentId'si yazılır (bkz. gidenzimmet).
      await firstValueFrom(
        this.allocationService.createAllocation({
          outgoingDocumentId,
          userId,
          createdUserId: userId,
          status,
          userType: 1
        })
      );
    } catch (err) {
      this.#toast.showToast('Uyarı', 'Evrak zarfa eklendi ancak zimmet aktarılamadı', 'warning');
      console.error('Zimmet aktarma hatası:', err);
    }
  }

  // ---- Manuel Evrak Ekleme Popup (Birim Evrak Sorumlusu) ----

  readonly manualEntryModalVisible = signal(false);
  readonly manualEntrySaving = signal(false);
  private pendingManualEnvelopeId: string | null = null;

  manualEntryForm: { qrCode: string; documentDate: string; securityDegree: number; subject: string; externalInstitutionId: ExternalInstitutionId | null } = {
    qrCode: '',
    documentDate: '',
    securityDegree: SecurityDegreeEnum.ServiceUseOnly,
    subject: '',
    externalInstitutionId: null
  };

  private openManualEntryModal(qrCode: string, envelopeId: string) {
    this.pendingManualEnvelopeId = envelopeId;
    // Alan birim, etiketteki aktif alıcı (zarfın kurumu) ile önceden seçili gelsin;
    // kullanıcı gerekirse popup içinden değiştirebilir.
    const defaultInstitutionId = this.previewEnvelope?.externalInstitutionId ?? null;
    this.manualEntryForm = {
      qrCode,
      documentDate: '',
      securityDegree: SecurityDegreeEnum.ServiceUseOnly,
      subject: '',
      externalInstitutionId: defaultInstitutionId
    };
    this.manualEntryModalVisible.set(true);
    this.cdr.markForCheck();
  }

  closeManualEntryModal() {
    if (this.manualEntrySaving()) return;
    this.manualEntryModalVisible.set(false);
  }

  async saveManualEntry() {
    if (!this.manualEntryForm.documentDate) {
      this.#toast.showToast('Uyarı', 'Belge tarihi zorunludur', 'warning');
      return;
    }

    if (!this.manualEntryForm.externalInstitutionId) {
      this.#toast.showToast('Uyarı', 'Nereye alanı zorunludur', 'warning');
      return;
    }

    const envelopeId = this.pendingManualEnvelopeId;
    const createdUserId = this.user()?.id;
    const departmentId = this.user()?.departmentId;

    if (!envelopeId || !createdUserId || !departmentId) {
      this.#toast.showToast('Hata', 'Kullanıcı/zarf bilgisi alınamadı', 'error');
      return;
    }

    this.manualEntrySaving.set(true);

    try {
      await firstValueFrom(
        this.outgoingDocumentService.createOutgoingDocument({
          qrCode: this.manualEntryForm.qrCode,
          documentDate: this.manualEntryForm.documentDate,
          securityDegree: this.manualEntryForm.securityDegree,
          subject: this.manualEntryForm.subject.trim() || undefined,
          departmentId,
          externalInstitutonId: this.manualEntryForm.externalInstitutionId,
          status: OutgoingDocumentStatus.Taslak,
          source: 1,
          createdUserId
        })
      );

      // Evrak az önce oluşturulduğu için ilk zimmet kaydı İlk Kayıt olarak düşer.
      await this.attachToEnvelope(this.manualEntryForm.qrCode, envelopeId, createdUserId, AllocationStatusEnum.IlkKayit);

      this.manualEntryModalVisible.set(false);
    } catch (err) {
      this.#toast.showToast('Hata', 'Evrak kaydedilemedi', 'error');
      console.error('Manuel evrak kaydetme hatası:', err);
    } finally {
      this.manualEntrySaving.set(false);
      this.cdr.markForCheck();
    }
  }

  // ---- Evrak Bilgisi Popup (sağdaki listede evraka tıklanınca) ----

  private readonly departmentService = inject(Department);
  private departments: DepartmentModel[] | null = null;

  readonly documentDetailVisible = signal(false);
  readonly documentDetailLoading = signal(false);
  readonly documentDetailQr = signal('');
  // null: yükleniyor ya da bulunamadı; dolu: gösterilecek evrak
  readonly documentDetail = signal<DocumentDetailView | null>(null);
  readonly documentDetailNotFound = signal(false);
  // Düzenleme modu için ham kayıt ve form durumu
  private documentDetailRaw: OutgoingDocumentModel | null = null;
  readonly documentDetailEditing = signal(false);
  readonly documentDetailSaving = signal(false);

  documentEditForm: DocumentEditForm = this.emptyDocumentEditForm();

  readonly documentTypeOptions = Object.entries(DocumentTypeLabels).map(([value, label]) => ({
    value: Number(value) as DocumentTypeEnum,
    label
  }));
  readonly securityDegreeOptions = Object.entries(SecurityDegreeLabels).map(([value, label]) => ({
    value: Number(value) as SecurityDegreeEnum,
    label
  }));
  readonly urgencyDegreeOptions = Object.entries(UrgencyDegreeLabels).map(([value, label]) => ({
    value: Number(value) as UrgencyDegreeEnum,
    label
  }));
  readonly actionRequiredOptions = actionRequiredOptions;

  private emptyDocumentEditForm(): DocumentEditForm {
    return {
      originalDocumentNumber: '',
      documentDate: '',
      subject: '',
      type: DocumentTypeEnum.Yazi,
      securityDegree: SecurityDegreeEnum.ServiceUseOnly,
      urgencyDegree: UrgencyDegreeEnum.Normal,
      actionRequired: true,
      externalInstitutionId: null
    };
  }

  private readonly outgoingStatusLabels: Record<number, string> = {
    [OutgoingDocumentStatus.Taslak]: 'Ön Kayıt',
    [OutgoingDocumentStatus.Gonderildi]: 'Gönderildi',
    [OutgoingDocumentStatus.TeslimEdildi]: 'Teslim Edildi',
    [OutgoingDocumentStatus.Iade]: 'İade'
  };

  async openDocumentDetail(doc: EnvelopeDocumentModel) {
    this.documentDetailQr.set(doc.qrCode);
    this.documentDetail.set(null);
    this.documentDetailRaw = null;
    this.documentDetailEditing.set(false);
    this.documentDetailNotFound.set(false);
    this.documentDetailVisible.set(true);
    this.documentDetailLoading.set(true);
    this.cdr.markForCheck();

    try {
      // Birim adları için birim listesi ilk açılışta bir kez çekilir.
      const [detail, departments] = await Promise.all([
        firstValueFrom(this.outgoingDocumentService.getByQrCode(doc.qrCode)),
        this.departments ? Promise.resolve(this.departments) : firstValueFrom(this.departmentService.getDepartments()).catch(() => [] as DepartmentModel[])
      ]);
      this.departments = departments;

      if (!detail) {
        this.documentDetailNotFound.set(true);
        return;
      }

      this.documentDetailRaw = detail;
      this.documentDetail.set(this.buildDocumentDetailView(detail));
    } catch (err: any) {
      if (err?.status === 404) {
        this.documentDetailNotFound.set(true);
      } else {
        this.#toast.showToast('Hata', 'Evrak bilgisi alınamadı', 'error');
        console.error('Evrak bilgisi hatası:', err);
        this.documentDetailVisible.set(false);
      }
    } finally {
      this.documentDetailLoading.set(false);
      this.cdr.markForCheck();
    }
  }

  closeDocumentDetail() {
    if (this.documentDetailSaving()) return;
    this.documentDetailVisible.set(false);
    this.documentDetailEditing.set(false);
  }

  startDocumentEdit() {
    const d = this.documentDetailRaw;
    if (!d || !this.documentDetail()?.canEdit) return;

    this.documentEditForm = {
      originalDocumentNumber: d.originalDocumentNumber ?? '',
      documentDate: (d.documentDate ?? '').split('T')[0],
      subject: d.subject ?? '',
      type: d.type ?? DocumentTypeEnum.Yazi,
      securityDegree: d.securityDegree ?? SecurityDegreeEnum.ServiceUseOnly,
      urgencyDegree: d.urgencyDegree ?? UrgencyDegreeEnum.Normal,
      actionRequired: d.actionRequired ?? true,
      externalInstitutionId: d.externalInstitutonId ?? null
    };
    this.documentDetailEditing.set(true);
  }

  cancelDocumentEdit() {
    if (this.documentDetailSaving()) return;
    this.documentDetailEditing.set(false);
  }

  async saveDocumentEdit() {
    const d = this.documentDetailRaw;
    if (!d) return;

    if (!this.documentEditForm.documentDate) {
      this.#toast.showToast('Uyarı', 'Belge tarihi zorunludur', 'warning');
      return;
    }

    if (!this.documentEditForm.externalInstitutionId) {
      this.#toast.showToast('Uyarı', 'Alan birim zorunludur', 'warning');
      return;
    }

    // createdUserId bilerek gönderilmiyor: backend "!= null" ise üzerine yazdığından
    // düzenleyen kullanıcı orijinal oluşturucunun yerine geçmesin (bkz. outgoingcreate).
    const body: Partial<OutgoingDocumentModel> = {
      id: d.id,
      qrCode: d.qrCode,
      originalDocumentNumber: this.documentEditForm.originalDocumentNumber.trim() || undefined,
      documentDate: this.documentEditForm.documentDate,
      subject: this.documentEditForm.subject.trim() || undefined,
      type: this.documentEditForm.type,
      securityDegree: this.documentEditForm.securityDegree,
      urgencyDegree: this.documentEditForm.urgencyDegree,
      actionRequired: this.documentEditForm.actionRequired,
      languageId: d.languageId ?? null,
      departmentId: d.departmentId,
      externalInstitutonId: this.documentEditForm.externalInstitutionId
    };

    this.documentDetailSaving.set(true);
    try {
      await firstValueFrom(this.outgoingDocumentService.updateOutgoingDocument(body));

      // Sunucudan tekrar çekmek yerine bilinen alanları yerel kayda işleyip görünümü tazeliyoruz.
      const updated: OutgoingDocumentModel = { ...d, ...body, externalInstitutonId: body.externalInstitutonId };
      this.documentDetailRaw = updated;
      this.documentDetail.set(this.buildDocumentDetailView(updated));
      this.documentDetailEditing.set(false);
      this.#toast.showToast('Başarılı', 'Evrak bilgisi güncellendi', 'success');
    } catch (err) {
      this.#toast.showToast('Hata', 'Evrak güncellenemedi', 'error');
      console.error('Evrak güncelleme hatası:', err);
    } finally {
      this.documentDetailSaving.set(false);
      this.cdr.markForCheck();
    }
  }

  private buildDocumentDetailView(d: OutgoingDocumentModel): DocumentDetailView {
    const departmentName = this.departments?.find(x => x.id === d.departmentId)?.name;
    const institutionName = d.externalInstitutionName || this.missionOptions.find(x => x.id === d.externalInstitutonId)?.name;
    const formatDate = (value?: string) => {
      if (!value) return '-';
      const date = new Date(value);
      return isNaN(date.getTime()) ? '-' : date.toLocaleDateString('tr-TR');
    };
    const labelOf = (map: Record<number, string>, value?: number) =>
      value != null && map[value] ? map[value] : '-';

    const subject = (d.subject ?? '').trim();
    const currentUserId = this.user()?.id;

    return {
      subject: subject || 'Konu belirtilmemiş',
      hasSubject: !!subject,
      // source 1: Evrak Takip / manuel kayıt (Atlas'tan gelenler düzenlenemez)
      canEdit: d.source === 1 && !!currentUserId && d.createdUserId === currentUserId,
      statusLabel: labelOf(this.outgoingStatusLabels, d.status),
      statusClass: (d.status != null && OutgoingDocumentStatusBadgeClass[d.status]) || '',
      typeLabel: labelOf(DocumentTypeLabels, d.type),
      dateLabel: formatDate(d.documentDate),
      rows: [
        { label: 'Orijinal Belge No', value: d.originalDocumentNumber || '-' },
        { label: 'Gereği / Bilgi', value: actionRequiredLabel(d.actionRequired) },
        { label: 'Gizlilik Derecesi', value: labelOf(SecurityDegreeLabels, d.securityDegree) },
        { label: 'İvedilik', value: labelOf(UrgencyDegreeLabels, d.urgencyDegree) },
        { label: 'Nereden', value: departmentName || '-' },
        { label: 'Nereye', value: institutionName || '-' }
      ]
    };
  }

  // Model tipini EnvelopeModel olarak ayarladık
  model: Partial<EnvelopeModel> = {
    externalInstitutionId: null,
    targetDepartmentId: null,
    departmentId: undefined,
    createdByUserId: '',
    unitName: '',
    address: '',
    envelopeNo: ''
  };

  ngOnInit(): void {
    this.loadMissions();
    this.loadDepartments();
    this.subscribeTargetChanges();

    const envelopeId = this.envelopeService.currentEnvelopeId;
    if (envelopeId) {
      this.loadEnvelopeDetail(envelopeId);
      this.envelopeService.clearSelectedEnvelope();
    }
  }

  private loadEnvelopeDetail(envelopeId: string) {
    this.envelopeService.getEnvelopeById(envelopeId).subscribe({
      next: (res: EnvelopeModel) => {
        if (res) {
          this.previewEnvelope = res;
          this.selectedEnvelope = res;
          this.isViewMode = true;
          this.cdr.markForCheck();
          this.focusQrInputSoon();
          this.loadEnvelopeDocuments(envelopeId);
        }
      },
      error: (err) => {
        this.#toast.showToast('Hata', 'Zarf bilgileri yüklenemedi', 'error');
        console.error(err);
      }
    });
  }

  private async loadEnvelopeDocuments(envelopeId: string) {
    this.loading = true;
    this.cdr.markForCheck();

    try {
      this.documents = await this.envelopeDocumentService.getEnvelopeDocumentsByEnvelopeId(envelopeId);
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }

  private loadMissions() {
    this.externalInstitutionService.getMissions().subscribe({
      next: (res) => {
        this.missionOptions = (res ?? []).filter(i => !i.isDeleted);
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error(err);
      }
    });
  }

  // Kurum içi birimler: "Gideceği Yer" seçeneği ve zarf özetindeki birim adı için.
  private loadDepartments() {
    this.departmentService.getDepartments().subscribe({
      next: (res) => {
        this.departments = res ?? [];
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Birimler yüklenemedi:', err);
      }
    });
  }

  previewEnvelope: EnvelopeModel | null = null;

  createEnvelope() {

    const userId = this.user()?.id;
    if (!userId) {
      this.#toast.showToast("Hata", "Kullanıcı bilgisi alınamadı", "error");
      return;
    }

    const selectedTarget = this.targetControl.value;
    if (!selectedTarget) {
      this.#toast.showToast('Uyarı', `Gideceği yer için bir ${this.targetKind() === 'department' ? 'birim' : this.targetKind() === 'mission' ? 'misyon' : 'kurum'} seçiniz`, 'warning');
      return;
    }

    // Kurum içi birim -> targetDepartmentId; misyon / dış kurum -> externalInstitutionId.
    const kind = this.targetKind();
    this.model.targetDepartmentId = kind === 'department' ? toDepartmentId(selectedTarget.id) : null;
    this.model.externalInstitutionId = kind === 'department' ? null : toExternalInstitutionId(selectedTarget.id);
    this.model.createdByUserId = userId;
    // Gönderen birim (zarfı oluşturan kullanıcının birimi)
    this.model.departmentId = this.user()?.departmentId;

    this.envelopeService.createEnvelope(this.model as EnvelopeModel).subscribe({
      next: (res: EnvelopeModel) => {
        if (res) {
          // Kayıt sonrası sol panel, Zarflar listesinden "Detaya Git" ile
          // gelinmiş gibi zarf özeti (görüntüleme) moduna geçer. Create yanıtı
          // hedef adını ve durumu join'lemeden dönebildiği için özet için
          // formda seçilen ad ve "Yeni Kayıt" durumu yerel olarak tamamlanır.
          const created: EnvelopeModel = {
            ...res,
            targetDepartmentId: res.targetDepartmentId ?? this.model.targetDepartmentId ?? null,
            externalInstitutionId: res.externalInstitutionId ?? this.model.externalInstitutionId ?? null,
            targetDepartmentName: res.targetDepartmentName || (kind === 'department' ? selectedTarget.name : undefined),
            externalInstitutionName: res.externalInstitutionName || (kind !== 'department' ? selectedTarget.name : undefined),
            status: res.status ?? EnvelopeStatus.Yeni
          };
          this.previewEnvelope = created;
          this.selectedEnvelope = created;
          this.isViewMode = true;
          this.cdr.markForCheck();
          this.focusQrInputSoon();
          this.#toast.showToast('Bilgi', 'Etiket Oluşturuldu', 'success');

          // Formu temizleme
          this.model = {
            id: '',
            envelopeNo: '',
            createdByUserId: '',
            externalInstitutionId: null,
            targetDepartmentId: null,
            departmentId: undefined,
            unitName: '',
            address: ''
          };

          // Autocomplete kontrolünü temizle
          this.lastAutoAddress = null;
          this.targetControl.setValue(null);
        }
      },
      error: (err) => {
        this.#toast.showToast('Hata', 'Etiket oluşturulamadı', 'error');
        console.error(err);
      }
    });
  }

  // ---- Etiket Önizleme Popup (sol panel başlığındaki göz ikonu) ----
  // Etiket görseli ve Yazdır butonu ayrı bir panel yerine bu popup'ta gösterilir. Görsel, yazıcıya giden 100 × 100 mm
  // belgenin kendisidir (iframe); Ayarlar'da yapılan değişiklik baskıyla birebir aynı görünür.

  readonly #sanitizer = inject(DomSanitizer);
  readonly labelPreviewVisible = signal(false);
  readonly labelSettingsOpen = signal(false);
  readonly labelSettings = signal<LabelPrintSettings>({ ...DEFAULT_LABEL_PRINT_SETTINGS });
  /** Ayarlar'daki yazı boyu satırları; sender: gönderen gizliyken gösterilmez */
  readonly labelFontRows: { key: LabelFontKey; label: string; sender?: boolean }[] = [
    { key: 'nameSize', label: 'Alıcı adı yazı boyu' },
    { key: 'addressSize', label: 'Adres yazı boyu' },
    { key: 'senderTitleSize', label: 'Gönderen başlığı yazı boyu', sender: true },
    { key: 'senderSize', label: 'Gönderen bilgisi yazı boyu', sender: true }
  ];
  /** Popup açılırken alınan zarf; iframe içeriği bu ve ayarlardan üretilir */
  readonly #labelPreviewEnvelope = signal<EnvelopeModel | null>(null);
  readonly labelPreviewHtml = computed<SafeHtml | null>(() => {
    const env = this.#labelPreviewEnvelope();
    const html = env ? this.#buildLabelHtml(env, this.labelSettings()) : null;
    return html ? this.#sanitizer.bypassSecurityTrustHtml(html) : null;
  });

  openLabelPreview() {
    if (!this.previewEnvelope) return;
    // Yazı boyları her zarf için varsayılandan başlar; küçültme yalnız o uzun adres için yapılır
    this.labelSettings.set({ ...DEFAULT_LABEL_PRINT_SETTINGS });
    this.#labelPreviewEnvelope.set(this.previewEnvelope);
    this.labelPreviewVisible.set(true);
  }

  closeLabelPreview() {
    this.labelPreviewVisible.set(false);
    this.labelSettingsOpen.set(false);
  }

  toggleLabelSetting(key: 'showReceiverTitle' | 'showSender', show: boolean) {
    this.labelSettings.update(s => ({ ...s, [key]: show }));
  }

  canChangeLabelFont(key: LabelFontKey, delta: number): boolean {
    const size = this.labelSettings()[key];
    return delta < 0 ? size > LABEL_FONT_LIMITS[key].min : size < LABEL_FONT_LIMITS[key].max;
  }

  changeLabelFont(key: LabelFontKey, delta: number) {
    const { min, max } = LABEL_FONT_LIMITS[key];
    this.labelSettings.update(s => ({
      ...s,
      [key]: Math.min(max, Math.max(min, s[key] + delta * LABEL_FONT_STEP_PT))
    }));
  }

  resetLabelSettings() {
    this.labelSettings.set({ ...DEFAULT_LABEL_PRINT_SETTINGS });
  }

  /** Önizleme iframe'i yüklenince adres, kalan yüksekliği dolduracak satır sayısına göre kesilir */
  onLabelPreviewLoad(frame: HTMLIFrameElement) {
    if (frame.contentDocument) this.#fitLabelAddress(frame.contentDocument);
  }

  previewData: any;

  openPreview() {
    if (!this.previewEnvelope) return;

    this.previewData = {
      ...this.previewEnvelope,
      departmentName: this.user()?.departmentName,
      // Alıcı satırı: kurum içi birim, misyon ya da dış kurum adı
      receiverName: this.targetNameOf(this.previewEnvelope)
    };

    this.previewOpen = true;
  }

  /**
   * Zarf etiketi TSC termal etiket yazıcısında 100 × 100 mm (kare) basılır; yöntem Etiket Oluştur'daki TSC tekli
   * etiketle aynı: sayfa ölçüsü @page ile sabitlenmiş bir belge, QR vektör SVG, yalnız siyah. html2pdf'in JPEG
   * görüntüsü termal yazıcıda bulanık çıkıyor, Chrome da yatay PDF sayfasını döndürüyordu.
   */
  directPrint() {
    const env = this.previewEnvelope;
    if (!env?.envelopeNo) return;
    const html = this.#buildLabelHtml(env, this.labelSettings());
    if (!html) return;

    // Gizli çerçevede yazdırılır; pencere kapanınca çerçeve kaldırılır
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(frame);
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) {
      frame.remove();
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
    win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 1000), { once: true });
    // Yazı tipi ve SVG yerleşsin diye kısa bekleme
    setTimeout(() => {
      this.#fitLabelAddress(doc);
      win.focus();
      win.print();
    }, 150);
  }

  /**
   * Adres satır sayısı sabit değil: alıcı adının altında kalan yüksekliğe kaç satır sığıyorsa o kadar gösterilir,
   * fazlası "…" ile kesilir. Böylece yazı küçültülünce uzun adresin daha çok satırı etikete sığar.
   */
  #fitLabelAddress(doc: Document) {
    const address = doc.querySelector<HTMLElement>('.address');
    const receiver = address?.parentElement;
    const win = doc.defaultView;
    if (!address || !receiver || !win) return;
    const lineHeight = parseFloat(win.getComputedStyle(address).lineHeight);
    if (!lineHeight) return;
    // .receiver position: relative; offsetTop başlık ve alıcı adının altından başlar
    const availableLines = () => Math.floor((receiver.clientHeight - address.offsetTop) / lineHeight);

    // Uzun kurum adı adresi tek satıra düşürmesin: adres en az 2 satır (ya da tamamı) sığana kadar
    // kurum adı ve alıcı kişi yazısı 1'er pt küçültülür, en fazla alt sınıra kadar
    address.style.setProperty('-webkit-line-clamp', 'none');
    const wanted = Math.min(2, Math.round(address.scrollHeight / lineHeight));
    const names = Array.from(receiver.querySelectorAll<HTMLElement>('.name, .unit'));
    const pt = 4 / 3; // 1 pt = 4/3 px
    let size = names.length ? parseFloat(win.getComputedStyle(names[0]).fontSize) : 0;
    while (names.length && availableLines() < wanted && size - pt >= LABEL_FONT_LIMITS.nameSize.min * pt) {
      size -= pt;
      names.forEach(n => (n.style.fontSize = `${size}px`));
    }

    address.style.setProperty('-webkit-line-clamp', String(Math.max(1, availableLines())));
  }

  /** Yazıcıya giden 100 × 100 mm etiket belgesi; önizleme iframe'i de aynı belgeyi gösterir */
  #buildLabelHtml(env: EnvelopeModel, settings: LabelPrintSettings): string | null {
    if (!env.envelopeNo) return null;

    const esc = (t?: string | null) => (t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
    const isDepartment = this.targetKindOf(env) === 'department';
    const no = env.envelopeNo;

    // QR: modül başına 1 birimlik viewBox; ardışık koyu modüller tek dikdörtgen
    const { modules } = createQr(no, { errorCorrectionLevel: 'M' });
    const n = modules.size;
    let rects = '';
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        if (!modules.get(row, col)) continue;
        const start = col;
        while (col + 1 < n && modules.get(row, col + 1)) col++;
        rects += `<rect x="${start}" y="${row}" width="${col - start + 1}" height="1"/>`;
      }
    }
    // Her modül tam sayıda yazıcı noktası: modüller eşit boyda ve keskin basılır
    const dotsPerModule = Math.max(1, Math.floor(TSC_QR_MAX_MM / (n * TSC_DOT_MM)));
    const qrMm = n * dotsPerModule * TSC_DOT_MM;
    const qr = `<svg viewBox="0 0 ${n} ${n}" width="${qrMm}mm" height="${qrMm}mm" shape-rendering="crispEdges">${rects}</svg>`;

    // Uzun adlar satır sınırında kesilir; etiket hiçbir zaman ikinci sayfaya taşmaz
    const address = env.address || (isDepartment ? 'Kurum içi dağıtım' : '');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Zarf Etiketi</title><style>
      @page { size: ${TSC_LABEL_WIDTH_MM}mm ${TSC_LABEL_HEIGHT_MM}mm; margin: 0; }
      /* overflow: önizleme çerçevesinde mm→px yuvarlamasından doğan 1px taşma kaydırma çubuğu açmasın */
      html, body { margin: 0; padding: 0; background: #fff; overflow: hidden; }
      /* Termal baskıda gri ton tırtıklı çıkar: her şey saf siyah; Arial her Windows'ta var */
      body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      /* Kargo etiketi düzeni: üstte alıcı (kalan yüksekliğin tamamı), ortada QR ve altında zarf numarası,
         en altta çizgiyle ayrılmış küçük gönderen bilgisi */
      .label { box-sizing: border-box; width: ${TSC_LABEL_WIDTH_MM}mm; height: ${TSC_LABEL_HEIGHT_MM}mm; overflow: hidden;
        padding: ${TSC_PADDING_MM}mm; display: flex; flex-direction: column; gap: 2.5mm; }
      .cap { font-size: 8pt; font-weight: 700; letter-spacing: 0.5pt; text-transform: uppercase; line-height: 1.1; }
      .clamp { overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; }
      /* Alıcı etiketin ana bilgisi: en büyük yazı. Adı ve adres boyu önizlemedeki Ayarlar'dan gelir;
         adres satır sayısı #fitLabelAddress ile kalan yere göre */
      .receiver { position: relative; flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; gap: 2.75mm; }
      .receiver .name { font-size: ${settings.nameSize}pt; font-weight: 700; line-height: 1.15; -webkit-line-clamp: 4; }
      /* Alıcı kişi kendi satırında, ad boyunda ve kalın olmayan yazıyla: uzun kurum adı kişinin adını kesmesin */
      .receiver .unit { flex: 0 0 auto; font-size: ${settings.nameSize}pt; line-height: 1.15; -webkit-line-clamp: 1; }
      .receiver .address { flex: 0 0 auto; font-size: ${settings.addressSize}pt; line-height: 1.2; -webkit-line-clamp: 6; }
      /* QR ve numarası yatayda ortalı; üstte gönderendeki gibi etiketin tam genişliğinde ince çizgi */
      .code { flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; gap: 2.5mm;
        margin: 0 -${TSC_PADDING_MM}mm; padding: 2.5mm ${TSC_PADDING_MM}mm 0; border-top: 0.25mm solid #000; }
      .code svg { display: block; }
      .code .no { font-size: 9.8pt; font-weight: 700; line-height: 1; white-space: nowrap; }
      /* Gönderen: ince çizginin altında küçük yazı; çizgi 0,25 mm = 2 yazıcı noktası. Negatif kenar boşluğuyla
         çizgi etiketin tam genişliğine uzar, yazı yine kenar boşluğu kadar içeride kalır */
      .sender { flex: 0 0 auto; margin: 0 -${TSC_PADDING_MM}mm; padding: 2mm ${TSC_PADDING_MM}mm 0; border-top: 0.25mm solid #000; display: flex; flex-direction: column; gap: 0.8mm; }
      /* Gönderen başlığı ve bilgisi boyu Ayarlar'dan gelir */
      .sender .cap { font-size: ${settings.senderTitleSize}pt; }
      .sender .name { font-size: ${settings.senderSize}pt; line-height: 1.2; -webkit-line-clamp: 2; }
      rect { fill: #000; }
    </style></head><body><div class="label">
      <div class="receiver">
        ${settings.showReceiverTitle ? '<div class="cap">Alıcı</div>' : ''}
        <div class="name clamp">${esc(this.targetNameOf(env)) || '-'}</div>
        ${env.unitName ? `<div class="unit clamp">${esc(env.unitName)}</div>` : ''}
        ${address ? `<div class="address clamp">${esc(address)}</div>` : ''}
      </div>
      <div class="code">${qr}<div class="no">${esc(no)}</div></div>
      ${settings.showSender ? `<div class="sender">
        <div class="cap">Gönderen:</div>
        <div class="name clamp">Dışişleri Bakanlığı${this.user()?.departmentName ? ` / ${esc(this.user()?.departmentName)}` : ''}</div>
      </div>` : ''}
    </div></body></html>`;
  }

// Ticket component içinde
loadingRemove = false; // yeni değişken

async removeDocument(id: string) {
  if (this.isDelivered) {
    this.#toast.showToast('Uyarı', 'Teslim edilmiş zarftan evrak çıkarılamaz', 'warning');
    return;
  }
  try {
    this.loadingRemove = true;
    this.cdr.markForCheck();

    await firstValueFrom(this.envelopeDocumentService.removeEnvelopeDocument(id));

    // Evrak listesinden çıkar
    this.documents = this.documents.filter(x => x.id !== id);

  } catch (error) {
    this.#toast.showToast('Hata', 'Evrak çıkarılamadı', 'error');
    console.error(error);
  } finally {
    this.loadingRemove = false;
    this.cdr.markForCheck();
  }
}
}