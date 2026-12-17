import { idKey } from '../../models/ids';
import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, signal, computed, effect, inject, OnInit } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule, FormsModule, FormControl } from '@angular/forms';
import { Router } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { FlexiToastService } from 'flexi-toast';
import GenericModel from '../../../components/generic-model/generic-model';
import { CommonModule } from '@angular/common';
import { BreadcrumbModel } from '../layouts/breadcrumb/breadcrumb';
import { IncomingDocumentService } from '../../services/incomingdocument';
import { AutoAllocationService, officersByRoot, recipientOfficerName } from '../../services/auto-allocation';
import { QrDocumentLookup, QrLookupStep } from '../../services/qr-document-lookup';
import { ScanPoolPullModal } from '../../../components/scan-pool-pull-modal/scan-pool-pull-modal';
import { DepartmentId } from '../../models/ids';
import { isPdfBlob, pdfObjectUrl } from '../../services/pdf-blob';
import { ScannedDocumentService } from '../../services/scanneddocument';
import { printSingleLabels, readLabelFormat } from '../../utils/label-print';
import { documentYearOptions, isValidDocumentNo, normalizeDocumentNo, withDocumentYear } from '../../utils/document-number';
import { Department, DepartmentModel, recipientDepartments } from '../../services/department';
import { ExternalInstitutionModel, INSTITUTION_CREATOR_ROLES, INSTITUTION_MIN_SEARCH, institutionSearch } from '../../services/external-institution';
import { InstitutionCreateDialog } from '../../components/institution-create-dialog/institution-create-dialog';
import { Observable, Subscription, concat, startWith, map, switchMap, tap, catchError, of } from 'rxjs';
import { CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { IncomingDocumentAttachmentService } from '../../services/incoming-document-attachment';
import {
  ATTACHMENT_DESCRIPTION_MAX as ELECTRONIC_ATTACHMENT_DESCRIPTION_MAX,
  ATTACHMENT_NAME_MAX,
  IncomingDocumentAttachmentModel,
  attachmentFileError,
  formatFileSize
} from '../../models/incoming-document-attachment.model';
import { ATLAS_MAPPING_NOTE, ATLAS_TEST_MODE_NOTE, AtlasEypValidation, AtlasTransferService } from '../../services/atlas-transfer';
import { AtlasTransferDetail } from '../../../components/atlas-transfer-detail/atlas-transfer-detail';
import { ATLAS_NOT_TRANSFERRED, AtlasErrorDetail } from '../../../components/atlas-error-detail/atlas-error-detail';
import { SimpleAutocompleteComponent } from '../simpleautocomplete/simpleautocomplete';
import {
  IncomingDocumentDistributionModel,
  IncomingDocumentModel,
  IncomingDocumentRecipientInput
} from '../../models/incoming-document/incoming-document.model';
import { Common } from '../../services/common';
import { DocumentTransaction } from '../../services/documenttransaction';
import { DocumentTransactionModel } from '../../models/documenttransaction.model';
import { SecurityDegreeEnum, SecurityDegreeLabels } from '../../models/securitydegree.model';
import { UrgencyDegreeEnum, UrgencyDegreeLabels } from '../../models/urgencydegree.model';
import { actionRequiredBadgeClass, actionRequiredLabel, actionRequiredOptions } from '../../models/actionrequired.model';
import { DocumentTypeEnum, extraIncomingDocumentType, incomingDocumentTypeOptions } from '../../models/documenttype.model';
import { DocumentAllocation } from '../../services/documentallocation';
import { RoleService } from '../../services/role-service';
import { UPLOAD_DOCUMENT_ROLES, UploadDocumentModal } from '../../../components/upload-document-modal/upload-document-modal';
import { DocumentUploadFlow } from '../../services/document-upload-flow';
import { INCOMING_STATUS_KAYIT, INCOMING_STATUS_ON_KAYIT, incomingErrorMessage, httpErrorDetail } from '../../services/incomingdocument';
import { PublishStatusEnum, PublishStatusLabels, publishStatusOf } from '../../models/publishstatus.model';

// Varsayılanlar: Tasnif Dışı (gelen evrak fiziki), Normal ivedilik, yeni alıcı Gereği, elektronik kopya yok, Türkçe (1)
const DETAIL_DEFAULTS = {
  securityDegree: SecurityDegreeEnum.Unclassified,
  urgencyDegree: UrgencyDegreeEnum.Normal,
  actionRequired: true,
  electronicCopy: false,
  languageId: 1,
} as const;

// Kaydet/Yayınla sonrası sıradaki evrak taslağında dolu kalan alanlar (Seri Kayıt'taki "Sabitle" gibi); seçim tarayıcıda
// hatırlanır, varsayılan Konu. Nereden her zaman kalır.
// Gizlilik sabitlenmez: numara kutusundaki çivi evrak numarası sabitleniyor gibi anlaşılıyordu
// Nereden sabitlenmez, her zaman taşınır (seri kayıtta evraklar aynı kurumdan gelir)
type EvrakPinKey = 'subject' | 'documentTypeId' | 'urgencyDegree' | 'recipients';
const PIN_KEYS: readonly EvrakPinKey[] = ['subject', 'documentTypeId', 'urgencyDegree', 'recipients'];
const PINS_STORAGE_KEY = 'evrakKayit.pins.v2';
const DEFAULT_PINS: EvrakPinKey[] = ['subject'];

/**
 * Seri gizli evrak kaydı: Kaydet/Yayınla sonrası açılan yeni evrak taslağının alanları (sabitlenen alanlar ve memurun
 * numarayı okutmadan önce taslağa girdikleri); okutulan evrak açılınca evrakın boş alanlarına yazılır
 */
interface NextDocumentCarry {
  subject: string | null;
  institution: ExternalInstitutionModel | null;
  securityDegree: SecurityDegreeEnum | null;
  urgencyDegree: UrgencyDegreeEnum | null;
  documentTypeId: DocumentTypeEnum | null;
  documentDate: string | null;
  orginalNo: string | null;
  recipients: { departmentId: DepartmentId; departmentName: string; actionRequired: boolean }[];
  /** Taslakta numara yazılıp Kaydet/Yayınla'ya basıldı: evrak açılınca alanlar yazılır ve yayına gönderilir */
  publish?: boolean;
}

// Konu en fazla bu kadar karakter (belgeden okunan konu da backend'de bu sınıra kısaltılır)
const SUBJECT_MAX = 300;

// Belgesiz kayıtta boş Konu'ya yazılan varsayılan; belgeden okunan konu bunun yerine geçebilir
const NO_FILE_SUBJECT = 'Fiziki Evrak';
const NO_FILE_ORIGINAL_NO = '-';

// Kaydet öncesi zorunlu alanlar (eksikse turuncu çerçeve)
type RequiredKey = 'securityDegree' | 'documentTypeId' | 'documentDate' | 'urgencyDegree' | 'orginalNo' | 'subject'
  | 'institution' | 'recipients';

// Ek açıklaması için sunucunun kabul ettiği en fazla karakter
const ATTACHMENT_DESCRIPTION_MAX = 1000;

// "Nereye" listesinin tek satırı: bir iç birim ve alıcı bazında Gereği/Bilgi.
// Formda not girilmez; sunucuda kayıtlı bir not varsa Update listeyi değiştirirken
// silinmesin diye görünmeden aynen geri gönderilir.
interface RecipientRow {
  key: number;
  control: FormControl<DepartmentModel | null>;
  actionRequired: boolean;
  notes: string | null;
  sub?: Subscription;
}

// Backend doğrulama mesajlarıyla aynı metinler
const RECIPIENT_ERRORS = {
  missing: 'Her alıcı için birim seçilmelidir!',
  duplicate: 'Aynı birim birden fazla kez alıcı olarak eklenemez!',
} as const;


// Yükleme kuyruğundaki dosya: sırayla tek tek yüklenir; hata alan dosya listede kalır (tekrar dene / kaldır)
type EvrakKayitTab = 'general' | 'detail' | 'attachments' | 'transaction' | 'transfer' | 'errors';

interface AttachmentUpload {
  key: number;
  file: File;
  status: 'pending' | 'uploading' | 'failed';
  error: string | null;
}

@Component({
  standalone: true,
  imports: [
    GenericModel,
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    SimpleAutocompleteComponent,
    UploadDocumentModal,
    DragDropModule,
    AtlasTransferDetail,
    AtlasErrorDetail,
    InstitutionCreateDialog,
    ScanPoolPullModal
  ],
  templateUrl: './evrakkayit.html',
  // Görsel dil Ön Kayıt / Zimmet ekranlarıyla aynı; ortak zm-* sınıfları
  // gidenevrak/zimmet.css'ten, ok-input gibi form parçaları onkayit.css'ten,
  // bu ekrana özgü ek-* sınıfları evrakkayit.css'ten gelir.
  styleUrls: ['../gidenevrak/zimmet/zimmet.css', '../onkayit/onkayit.css', './evrakkayit.css', './evrak-stage.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class Evrakkayit implements OnInit {
  publish = signal(false);

  // Başlık kutusu ve alt özette gösterilen evrak sayısı (qrCode)
  readonly documentNo = signal<string>('');

  // Evrak numarasının tekli etiketi (TSC 40 × 30 mm); Etiket Oluştur'daki tekli baskıyla aynı kod ve biçim (QR / barkod)
  printLabel() {
    const no = this.documentNo().trim();
    if (!no) return;
    try {
      printSingleLabels([no], readLabelFormat());
    } catch (err) {
      // Barkod (Code 128) yalnızca İngilizce harf, rakam ve işaretleri basabilir
      this.toast.showToast('Etiket basılamadı', err instanceof Error ? err.message : 'Etiket oluşturulamadı.', 'error');
    }
  }

  // ---- Sıradaki evrak (gizli evrakların art arda kaydı) ----
  // Kaydet/Yayınla başarılı olunca kaydedilen evrak ekrandan çıkar ve form yeni evrak taslağına döner: sabitlenen
  // Nereden ile sabitlenen alanlar (varsayılan Konu) kalır, diğerleri yeni evrak gibi gelir (Belge Tarihi bugün), numara kutusunun altında
  // sıradaki evrak numarası alanı açılır. Numara bu ekranda QR Okut kurallarıyla aranır (QrDocumentLookup; ön kaydı
  // yoksa kendiliğinden açılır), evrak aynı ekranda yüklenir ve taslaktaki alanlar evrakın boş alanlarına yazılır.
  readonly nextOpen = signal(false);
  private readonly qrLookup = inject(QrDocumentLookup);
  /** Sıradaki evrak aranıyor / taranmış belge aktarılıyor */
  readonly nextLoading = signal<QrLookupStep | null>(null);
  // Numaranın birden fazla taraması varsa Taranandan Çek penceresi açılır; seçim sonrası taslak bununla aktarılır
  readonly scanPullCode = signal<string | null>(null);
  private scanPullCarry: NextDocumentCarry | null = null;
  // Aynı anda iki evrak yüklenirse yalnızca sonuncunun cevabı ekrana yazılır
  private loadSeq = 0;
  /** Taslağa geçmeden önce kaydedilen evrakın numarası */
  readonly nextSavedNo = signal('');
  readonly yearOptions = documentYearOptions();
  readonly nextYear = signal(this.yearOptions[0]);
  /** Alandaki yazı (yalnızca yıl seçiminin görünürlüğü için) */
  readonly nextTyped = signal('');
  readonly nextHasYear = computed(() => this.nextTyped().includes('/'));
  /** Alandaki numara yıl ile birlikte (alt özet ve taslaktan Kaydet/Yayınla için) */
  readonly nextCode = computed(() => normalizeDocumentNo(withDocumentYear(this.nextTyped(), this.nextYear())));
  readonly nextCodeValid = computed(() => isValidDocumentNo(this.nextCode()));
  // Taslaktan Kaydet/Yayınla ile açılan evrak: alıcılar okununca kendiliğinden yayına gönderilir
  private autoPublishPending = false;
  // Taşınan alıcılar, evrakın kayıtlı alıcıları okunduktan sonra (alıcısı yoksa) yazılır
  private carriedRecipients: NextDocumentCarry['recipients'] | null = null;

  // ---- Sabitle ----
  readonly pins = signal<ReadonlySet<EvrakPinKey>>(this.readPins());

  isPinned(key: EvrakPinKey): boolean {
    return this.pins().has(key);
  }

  togglePin(key: EvrakPinKey) {
    const next = new Set(this.pins());
    if (next.has(key)) next.delete(key); else next.add(key);
    this.pins.set(next);
    try { localStorage.setItem(PINS_STORAGE_KEY, JSON.stringify([...next])); } catch { /* depolama kapalı olabilir */ }
  }

  private readPins(): Set<EvrakPinKey> {
    try {
      const raw = localStorage.getItem(PINS_STORAGE_KEY);
      // Eskiden kaydedilmiş, artık sabitlenemeyen alanlar (gizlilik) yok sayılır
      return new Set(raw ? (JSON.parse(raw) as EvrakPinKey[]).filter(k => PIN_KEYS.includes(k)) : DEFAULT_PINS);
    } catch {
      return new Set(DEFAULT_PINS);
    }
  }

  // Kaydedilen evrak ekrandan kaldırılır (sekmeler, önizleme, ekler, yayın durumu); form yeni evrak gibi boşalır,
  // sabitlenen alanlar düzenlenebilir hâlde kalır. Taslakta kaydetme kapalıdır, önce numara okutulur.
  private openNext(savedNo: string) {
    const v = this.form.getRawValue();
    const pinned = (key: EvrakPinKey) => this.isPinned(key);
    const rows = pinned('recipients') ? this.recipientRows().filter(r => r.control.value?.id) : [];

    this.clearLoadedDocument();

    this.form.reset({
      id: '', qrCode: '', orginalNo: '', nereden: '', nereye: '', documentDate: '', notes: '', documentName: '',
      subject: pinned('subject') ? v.subject ?? '' : '',
      externalInstitutionId: v.externalInstitutionId ?? null,
      documentTypeId: pinned('documentTypeId') ? v.documentTypeId ?? null : null,
      securityDegree: DETAIL_DEFAULTS.securityDegree,
      urgencyDegree: pinned('urgencyDegree') ? v.urgencyDegree ?? DETAIL_DEFAULTS.urgencyDegree : DETAIL_DEFAULTS.urgencyDegree
    });
    this.formDetail.reset({
      id: '', status: '', electronicCopy: DETAIL_DEFAULTS.electronicCopy, languageId: DETAIL_DEFAULTS.languageId,
      pageCount: '', hasAttachment: null, attachmentDescription: '', ocrStatus: '', release: ''
    });
    // Konu boş kalır (sabitlenmediyse); okutulan evrakta boşsa "Fiziki Evrak" orada yazılır
    this.applyNoFileDefaults(false);

    this.setRecipientRows(rows.map(r => this.createRecipientRow(r.control.value, r.actionRequired)));
    this.ensureRecipientRow();

    this.nextSavedNo.set(savedNo);
    this.nextTyped.set('');
    this.nextOpen.set(true);
    this.focusNextInput();
  }

  // Yüklü evrak ekrandan kaldırılır: yayın durumu, önizleme, ekler, alıcılar, sekmeler; formlar varsayılana döner
  private clearLoadedDocument() {
    this.loadSeq++;
    this.resetRequired();
    this.loadedDoc.set(null);
    this.loadedStatus.set(null);
    this.publishState.set(PublishStatusEnum.Yayinlanmadi);
    this.activeStatus.set(false);
    this.publishError.set(null);
    this.publishRejection.set(null);
    this.lastValidation.set(null);
    this.setTab('general');
    this.clearPdf();
    this.hasDocument.set(false);
    this.attachments.set([]);
    this.closeAttachmentPreview();
    this.transactionData.set([]);
    this.savedRecipients = [];
    this.recipientsLoading.set(false);
    this.recipientsLoadFailed.set(false);
    this.setRecipientRows([]);
    this.carriedRecipients = null;
    this.autoPublishPending = false;

    this.form.reset({
      id: '', qrCode: '', orginalNo: '', subject: '', nereden: '', nereye: '', documentDate: '', notes: '',
      documentName: '', externalInstitutionId: null, documentTypeId: null,
      securityDegree: DETAIL_DEFAULTS.securityDegree, urgencyDegree: DETAIL_DEFAULTS.urgencyDegree
    });
    this.formDetail.reset({
      id: '', status: '', electronicCopy: DETAIL_DEFAULTS.electronicCopy, languageId: DETAIL_DEFAULTS.languageId,
      pageCount: '', hasAttachment: null, attachmentDescription: '', ocrStatus: '', release: ''
    });
  }

  // Evrak sayfa değiştirmeden bu ekranda açılır (sıradaki evrak, önceki evrak, vazgeç)
  private loadDocument(code: string, carry: NextDocumentCarry | null, noFileDefaults: boolean) {
    this.incomingDocumentService.setSelectedIncomingDocument(code);
    this.incomingDocumentService.setIncomingDocumentUpdateType('2');
    this.nextOpen.set(false);
    this.nextLoading.set(null);
    this.clearLoadedDocument();
    this.loadByQrCode(code, carry, noFileDefaults);
  }

  // Sıradaki evrakın numarası bu ekranda aranır; açılabiliyorsa taslakla birlikte yüklenir
  private async lookupNext(code: string, publish: boolean) {
    if (this.nextLoading()) return;
    const carry: NextDocumentCarry = { ...this.draftCarry(), publish };

    this.nextLoading.set('search');
    const outcome = await this.qrLookup.resolve(code, step => this.nextLoading.set(step));
    // Arama sürerken vazgeçildiyse (taslak kapandı) sonuç yok sayılır
    if (!this.nextOpen()) return;
    this.nextLoading.set(null);

    switch (outcome.kind) {
      case 'open':
        // Kaydı yapılmış evrak sıradaki evrak olarak açılmaz; taslak kalır, başka numara okutulur
        if (outcome.registered) {
          this.toast.showToast('Evrak zaten kayıtlı', `${code} numaralı evrakın kaydı yapılmış. Sıradaki evrakın numarasını okutun.`, 'warning');
          const input = document.querySelector<HTMLInputElement>('#ek-next-input');
          if (input) input.value = '';
          this.nextTyped.set('');
          break;
        }
        this.loadDocument(code, carry, outcome.noFile);
        return;
      case 'choose-scan':
        this.scanPullCarry = carry;
        this.scanPullCode.set(code);
        return;
      case 'not-found':
        this.toast.showToast('Evrak ön kaydı bulunamadı', 'Girilen numaraya ait evrak ön kaydı bulunamadı.', 'error');
        break;
      case 'not-scanned':
        this.toast.showToast('Belge henüz taranmamış', 'Tarama işlemi tamamlandıktan sonra kayıt yapılabilir.', 'warning');
        break;
    }
    this.focusNextInput();
  }

  onScanPulled(code: string) {
    const carry = this.scanPullCarry;
    this.scanPullCode.set(null);
    this.scanPullCarry = null;
    this.toast.showToast('Başarılı', `Taranmış belge ${code} numaralı evraka bağlandı.`, 'success');
    this.loadDocument(code, carry, false);
  }

  closeScanPull() {
    this.scanPullCode.set(null);
    this.scanPullCarry = null;
    this.focusNextInput();
  }

  // Taslaktaki alanlar sıradaki evraka aktarılır
  private draftCarry(): NextDocumentCarry {
    const v = this.form.getRawValue();
    return {
      subject: v.subject?.trim() || null,
      institution: v.externalInstitutionId ?? null,
      securityDegree: v.securityDegree ?? null,
      urgencyDegree: v.urgencyDegree ?? null,
      documentTypeId: v.documentTypeId ?? null,
      documentDate: v.documentDate || null,
      orginalNo: v.orginalNo?.trim() || null,
      recipients: this.recipientRows()
        .filter(r => r.control.value?.id)
        .map(r => ({ departmentId: r.control.value!.id, departmentName: r.control.value!.name, actionRequired: r.actionRequired }))
    };
  }

  // Vazgeç: taslak bırakılır, kaydedilen evrak yeniden açılır
  closeNext() {
    const saved = this.nextSavedNo();
    if (saved) this.loadDocument(saved, null, false);
    else this.nextOpen.set(false);
  }

  setNextYear(year: number | string) {
    this.nextYear.set(Number(year));
    this.focusNextInput();
  }

  private focusNextInput() {
    setTimeout(() => document.querySelector<HTMLInputElement>('#ek-next-input')?.focus());
  }

  // Okuyucu '/' yerine '.' gönderse bile alanda anında '/' görünür (QR Okut'taki gibi)
  onNextInput(event: Event) {
    const input = event.target as HTMLInputElement;
    const normalized = normalizeDocumentNo(input.value);
    if (normalized !== input.value) {
      const caret = input.selectionStart;
      input.value = normalized;
      input.setSelectionRange(caret, caret);
    }
    this.nextTyped.set(input.value);
  }

  onNextKeydown(event: KeyboardEvent) {
    if (this.nextLoading()) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeNext();
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();

    const input = event.target as HTMLInputElement;
    const code = normalizeDocumentNo(withDocumentYear(input.value, this.nextYear()));
    if (!code) return;
    // Yanlış okutulan barkod ön kayıt açtırmasın diye numara burada da denetlenir
    if (!isValidDocumentNo(code)) {
      this.toast.showToast('Geçerli bir evrak no girin', 'Evrak numarası yıl ve eğik çizgi ile başlar (ör. 2026/12345678).', 'warning');
      return;
    }
    if (code === this.nextSavedNo()) {
      this.toast.showToast('Bilgi', 'Bu evrak az önce kaydedildi; sıradaki evrakın numarasını okutun.', 'warning');
      return;
    }
    this.lookupNext(code, false);
  }

  // Taslakta numara yazılıp Enter yerine Kaydet/Yayınla'ya basıldı: evrak açılır, taslak yazılır ve yayınlanır
  private publishNext() {
    const code = this.nextCode();
    if (!this.nextCodeValid()) {
      this.toast.showToast('Geçerli bir evrak no girin', 'Önce sıradaki evrakın numarasını okutun (ör. 2026/12345678).', 'warning');
      this.focusNextInput();
      return;
    }
    if (code === this.nextSavedNo()) {
      this.toast.showToast('Bilgi', 'Bu evrak az önce kaydedildi; sıradaki evrakın numarasını okutun.', 'warning');
      return;
    }
    this.lookupNext(code, true);
  }

  // Taşınan alanlar yalnızca evrakta boşsa yazılır (ön kayıtta girilmiş bilgi korunur)
  private applyCarry(carry: NextDocumentCarry, doc: IncomingDocumentModel) {
    if (carry.subject && !doc.subject?.trim()) this.form.patchValue({ subject: carry.subject });
    const institutionId = doc.externalInstitutionId;
    if (carry.institution && (institutionId === null || institutionId === undefined || institutionId === 0)) {
      this.externalInstitutionControl.setValue(carry.institution);
    }
    // Ön kayıtta gizlilik / ivedilik girilmez; Tasnif Dışı ve Normal yalnızca varsayılandır
    if (carry.securityDegree && (!doc.securityDegree || doc.securityDegree === SecurityDegreeEnum.Unclassified)) {
      this.securityDegreeControl.setValue(carry.securityDegree);
    }
    if (carry.urgencyDegree && (!doc.urgencyDegree || doc.urgencyDegree === UrgencyDegreeEnum.Normal)) {
      this.form.patchValue({ urgencyDegree: carry.urgencyDegree });
    }
    if (carry.documentTypeId && !doc.documentTypeId) this.form.patchValue({ documentTypeId: carry.documentTypeId });
    if (carry.documentDate && !doc.documentDate) this.form.patchValue({ documentDate: carry.documentDate });
    if (carry.orginalNo && !doc.orginalNo?.trim()) this.form.patchValue({ orginalNo: carry.orginalNo });
  }

  // Sol karttaki sekmeler (Bootstrap tab JS yerine sinyal ile yönetilir)
  readonly activeTab = signal<EvrakKayitTab>('general');

  setTab(tab: EvrakKayitTab) {
    this.activeTab.set(tab);
    if (tab === 'transaction') this.loadTransactions();
  }

  // Atlas'a yayın durumu (submissionStatus); evrakın akış durumundan (docStatus) ayrıdır.
  readonly publishState = signal<PublishStatusEnum>(PublishStatusEnum.Yayinlanmadi);

  // Başlıktaki durum rozeti: yayın durumu öncelikli, aksi halde kayıt durumu
  readonly statusBadge = computed(() => {
    switch (this.publishState()) {
      case PublishStatusEnum.Yayinlandi: return { text: 'Yayınlandı', tone: 'success', icon: 'verified' };
      case PublishStatusEnum.AktarimSirasinda: return { text: 'Aktarım Sırasında', tone: 'warning', icon: 'hourglass_top' };
      case PublishStatusEnum.Aktariliyor: return { text: 'Aktarılıyor', tone: 'warning', icon: 'sync' };
      case PublishStatusEnum.AktarimHatali: return { text: ATLAS_NOT_TRANSFERRED, tone: 'danger', icon: 'error' };
      default: return { text: 'Kayıt', tone: 'info', icon: 'edit_document' };
    }
  });

  // Önizleme başlığındaki yayın rozeti yalnızca yayına gönderilmiş evrakta görünür
  readonly showPublishPill = computed(() => this.publishState() !== PublishStatusEnum.Yayinlanmadi);

  // Yayına gönderilen evrakın durumu okunur; Aktarım Sırasında / Aktarılıyor iken ya da
  // yayınlandıysa Kaydet ve Yayınla butonları pasiftir (aynı evrak tekrar sıraya alınmaz).
  // Aktarım hatalıysa servis yeniden denemez; butonlar açık kalır, kullanıcı eksiği düzeltip
  // Yayınla derse evrak güncel bilgilerle yeniden sıraya girer.
  private applyPublishState(doc: IncomingDocumentModel) {
    const state = publishStatusOf(doc);
    if (state !== this.publishState()) this.errorsReloadKey.update(k => k + 1);
    this.publishState.set(state);
    this.loadPublishError(state === PublishStatusEnum.AktarimHatali ? doc.id : null);
    this.activeStatus.set(
      state === PublishStatusEnum.AktarimSirasinda
      || state === PublishStatusEnum.Aktariliyor
      || state === PublishStatusEnum.Yayinlandi
    );
  }

  // Aktarım Hatalı evrakın nedeni: evrak modelinde yok, yalnızca GetFailed listesinden okunur
  readonly publishError = signal<string | null>(null);
  readonly mappingNote = ATLAS_MAPPING_NOTE;
  readonly testModeNote = ATLAS_TEST_MODE_NOTE;
  private atlasTransferService = inject(AtlasTransferService);

  // Test modunda Yayınla evrakı Atlas'a kaydetmez; GetStatus okunamazsa (yetki vb.) not gösterilmez
  readonly atlasTestMode = signal(false);

  private loadAtlasTestMode() {
    this.atlasTransferService.getStatus().pipe(catchError(() => of(null)))
      .subscribe(s => this.atlasTestMode.set(s?.testMode ?? false));
  }

  private loadPublishError(documentId: string | null | undefined) {
    this.publishError.set(null);
    if (!documentId) return;
    this.atlasTransferService.getFailed().pipe(catchError(() => of([]))).subscribe(list => {
      const failure = list.find(f => f.documentId === documentId);
      if (failure && this.publishState() === PublishStatusEnum.AktarimHatali) {
        this.publishError.set(failure.lastError || 'Atlas aktarımı hatalı; neden bildirilmedi.');
      }
    });
  }

  private fb = inject(FormBuilder);
  private router = inject(Router);
  private incomingDocumentService = inject(IncomingDocumentService);
  private departmentService = inject(Department);
  private toast = inject(FlexiToastService);
  private sanitizer = inject(DomSanitizer);
  private allocationService = inject(DocumentAllocation);
  readonly #destroyRef = inject(DestroyRef);
  // Evrağın sunucudan yüklendiği andaki durumu; ilk kayıtta (Ön Kayıt -> Kayıt)
  // zimmetin kayıt yapan personele devredilmesi buna göre tetiklenir.
  private loadedStatus = signal<number | null>(null);
  public docStatus = signal<number>(2);
  activeStatus = signal(false);
  readonly #common = inject(Common);
  readonly user = computed(() => this.#common.user());

  form!: FormGroup;
  formDetail!: FormGroup;

  readonly departments = signal<DepartmentModel[]>([]);
  readonly departmentsLoading = signal(true);
  // Nereden: ~160.000 kurum olduğu için liste indirilmez, yazılan metin sunucuda aranır (misyonlar dahil)
  readonly institutionSearch = institutionSearch();
  readonly institutionMinSearch = INSTITUTION_MIN_SEARCH;
  // Listede bulunamayan kurum eklenebilir; pencere açıkken aramaya yazılan metni tutar
  readonly canAddInstitution = computed(() => this.roleService.hasAny(INSTITUTION_CREATOR_ROLES) && !this.atlasLocked());
  readonly addingInstitution = signal<string | null>(null);

  onInstitutionCreated(institution: ExternalInstitutionModel | null): void {
    this.addingInstitution.set(null);
    if (!institution) return;
    this.externalInstitutionControl.setValue(institution);
    this.externalInstitutionControl.markAsDirty();
  }

  // ---- Nereye: birden fazla iç birim (alıcı bazında Gereği/Bilgi ve not) ----
  // Alıcılar evrakla birlikte Create / Update'e "recipients" olarak gider; Update'te liste
  // mevcut alıcıların yerine geçtiği için formdaki listenin tamamı gönderilir.
  readonly recipientRows = signal<RecipientRow[]>([]);
  readonly recipientsLoading = signal(false);
  // Mevcut alıcılar okunamadıysa liste düzenlenemez ve Update'e recipients gönderilmez;
  // aksi halde eksik liste sunucudaki alıcıların yerine geçerdi.
  readonly recipientsLoadFailed = signal(false);
  readonly actionRequiredLabel = actionRequiredLabel;
  readonly actionRequiredBadgeClass = actionRequiredBadgeClass;
  private nextRecipientKey = 1;
  // Satır nesneleri her değişiklikte yenilenir; DOM (ve birim kutusu) korunsun diye key ile izlenir
  readonly trackRecipient = (_: number, row: RecipientRow) => row.key;
  // Sunucudaki son alıcı listesi; detay kaydında evrağın Gereği/Bilgi değeri bundan hesaplanır
  private savedRecipients: IncomingDocumentRecipientInput[] = [];

  // Atlas kilidi: Aktarım Sırasında (2), Aktarılıyor (3) ve Yayınlandı (4). EYP paketi ilk denemede
  // üretilip sonraki denemelerde aynen gönderildiğinden bu durumlarda yapılan değişiklik Atlas'a
  // gitmeyebilir. Aktarım Hatalı (5) evrak düzenlenebilir; yeniden yayınlanınca paket yenilenir.
  readonly atlasLocked = computed(() =>
    this.publishState() === PublishStatusEnum.AktarimSirasinda
    || this.publishState() === PublishStatusEnum.Aktariliyor
    || this.publishState() === PublishStatusEnum.Yayinlandi);

  // Atlas kilidindeki evrakta "Nereye" listesi salt okunur gösterilir
  readonly recipientsReadOnly = this.atlasLocked;

  // Aynı birimin seçildiği satırlar (ilk satır hariç) uyarı rengiyle işaretlenir
  readonly duplicateRecipientKeys = computed(() => {
    const seen = new Set<string>();
    const dup = new Set<number>();
    for (const row of this.recipientRows()) {
      const id = idKey(row.control.value?.id);
      if (!id) continue;
      if (seen.has(id)) dup.add(row.key); else seen.add(id);
    }
    return dup;
  });

  // Genel Müdürlük / GMY seçilince birim adının sağında o birimin evrak sorumlusu (otomatik zimmet kişisi) gösterilir
  readonly #officers = toSignal(inject(AutoAllocationService).getOfficers(), { initialValue: [] });
  readonly #officerByRoot = computed(() => officersByRoot(this.#officers()));
  readonly #departmentById = computed(() => new Map(this.departments().map(d => [idKey(d.id) ?? '', d])));

  recipientOfficer(departmentId: DepartmentModel['id'] | null | undefined): string | null {
    return recipientOfficerName(departmentId, this.#departmentById(), this.#officerByRoot());
  }

  // Nereye'de seçilebilen birimler: daire başkanlığı ve üstü (altındaki şube / birimler listelenmez)
  private readonly recipientDepartmentList = computed(() => recipientDepartments(this.departments()));

  // Her satırın seçenekleri: başka satırda seçilmiş birimler listede görünmez
  readonly recipientOptions = computed(() => {
    const rows = this.recipientRows();
    const all = this.recipientDepartmentList();
    const options = new Map<number, DepartmentModel[]>();
    for (const row of rows) {
      const taken = new Set(rows.filter(r => r.key !== row.key)
        .map(r => idKey(r.control.value?.id)).filter(Boolean));
      options.set(row.key, taken.size ? all.filter(d => !taken.has(idKey(d.id))) : all);
    }
    return options;
  });

  get externalInstitutionControl(): FormControl<ExternalInstitutionModel | null> {
    return this.form.get('externalInstitutionId') as FormControl<ExternalInstitutionModel | null>;
  }

  // Üst kutudaki gizlilik derecesi seçimi form etiketinin dışında durduğu için
  // formControlName yerine doğrudan bağlanır; değer yine ana formla kaydedilir.
  get securityDegreeControl(): FormControl<SecurityDegreeEnum | null> {
    return this.form.get('securityDegree') as FormControl<SecurityDegreeEnum | null>;
  }

  // Evrak PDF'i token'lı istekle blob olarak alınır; iframe'e ve "Yeni Sekmede" bağlantısına blob adresi verilir
  private readonly pdfBlobUrl = signal<string | null>(null);
  private pdfSub?: Subscription;
  readonly #pdfCleanup = inject(DestroyRef).onDestroy(() => this.clearPdf());

  readonly pdfUrl = computed<SafeResourceUrl | null>(() => {
    const url = this.pdfBlobUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url + '#zoom=80') : null;
  });

  // "Yeni sekmede aç" bağlantısı için ham PDF adresi
  readonly pdfRawUrl = computed<string | null>(() => this.pdfBlobUrl());

  // PDF yükleme hazır flag sinyali
  readonly isPdfReady = signal(false);

  // Evrakta taranmış/yüklenmiş dosya var mı; yoksa sağ panelde "Belge yüklenmedi"
  // durumu ve (yetkili roller için) yükleme seçeneği gösterilir.
  readonly hasDocument = signal(false);

  // Üst kutudaki gizlilik derecesi seçimi (zoneless: şablon bu sinyalden okur).
  // Belge yüklü değilken Gizli / Çok Gizli seçiliyse önizleme alanında mühür gösterilir.
  readonly selectedSecurityDegree = signal<SecurityDegreeEnum>(DETAIL_DEFAULTS.securityDegree);

  private static readonly stampLabels: Partial<Record<SecurityDegreeEnum, string>> = {
    [SecurityDegreeEnum.Confidential]: 'GİZLİ',
    [SecurityDegreeEnum.TopSecret]: 'ÇOK GİZLİ',
    [SecurityDegreeEnum.Crypto]: 'KRİPTO'
  };

  readonly securityStamp = computed(() => Evrakkayit.stampLabels[this.selectedSecurityDegree()] ?? null);
  readonly showSecurityStamp = computed(() => !this.hasDocument() && !!this.securityStamp());

  // ---- Belge Yükle (Evrak Kayıt içinden) ----
  // Akış Ön Kayıtlar / QR Okut ile aynı: yükle -> evrak Kayıt Tamamlandı ->
  // zimmet yükleyene Devir (DocumentUploadFlow). Sonuç ekrana yansıtılır.
  private readonly roleService = inject(RoleService);
  private readonly uploadFlow = inject(DocumentUploadFlow);
  readonly canUploadDocument = computed(() => this.roleService.hasAny(UPLOAD_DOCUMENT_ROLES));
  // Sunucudan yüklenen evrak; yükleme penceresine verilir
  private readonly loadedDoc = signal<IncomingDocumentModel | null>(null);

  // ---- Belgeden okunan öneriler (sayfa sayısı, orijinal no, evrak tarihi, konu) ----
  // PDF'in metin katmanından okunur; yalnızca boş alanlara yazılır (Konu'da "Fiziki Evrak" varsayılanının yerine de).
  // Okunamazsa ya da istek başarısızsa hiçbir şey yapılmaz.
  readonly #scannedDocuments = inject(ScannedDocumentService);

  private suggestFromPdf(doc: IncomingDocumentModel) {
    const id = doc.id;
    if (!doc.documentName || !id) return;

    this.#scannedDocuments.getPdfFields(doc.documentName).subscribe(fields => {
      // Bu arada başka evrak açıldıysa ya da alanlar düzenlemeye kapalıysa (yayınlanmış) dokunulmaz
      if (!fields || this.loadedDoc()?.id !== id) return;

      // Orijinal belge no boşsa ya da yalnızca belgesiz kayıt varsayılanı ("-") duruyorsa belgedeki numara yazılır
      const orginalNo = this.form.get('orginalNo');
      const currentNo = String(orginalNo?.value ?? '').trim();
      if (fields.originalNo && orginalNo?.enabled && (!currentNo || currentNo === NO_FILE_ORIGINAL_NO)) {
        orginalNo.setValue(fields.originalNo);
      }
      const documentDate = this.form.get('documentDate');
      const date = fields.documentDate?.split('T')[0];
      if (date && documentDate?.enabled && !documentDate.value) {
        documentDate.setValue(date);
      }
      // Konu boşsa ya da yalnızca belgesiz kayıt varsayılanı ("Fiziki Evrak") duruyorsa belgedeki konu yazılır
      const subject = this.form.get('subject');
      const currentSubject = String(subject?.value ?? '').trim();
      if (fields.subject && subject?.enabled && (!currentSubject || currentSubject === NO_FILE_SUBJECT)) {
        subject.setValue(fields.subject);
      }
      const pageCount = this.formDetail.get('pageCount');
      if (fields.pageCount && pageCount?.enabled && (pageCount.value === null || pageCount.value === '' || pageCount.value === undefined)) {
        pageCount.setValue(fields.pageCount);
      }
    });
  }

  readonly uploadDoc = signal<IncomingDocumentModel | null>(null);
  readonly uploadLoading = signal(false);

  // ---- Aktarım sekmesi ----
  // Yayından sorumlu evrak kayıt personeli (Gelen Evrak) ve yönetici görür: aktarım durumu, denemeler,
  // Atlas'ta Doğrula, Yeniden Dene. Paket üretme / indirme yalnızca yönetici (AtlasTransferDetail).
  // Yayınlanmamış evrakta paket olmaz ama sekme açıktır: yayından önce Atlas'ta doğrulanabilir.
  readonly loadedDocId = computed(() => this.loadedDoc()?.id ?? null);
  readonly canSeeTransfer = computed(() =>
    !!this.loadedDocId() && this.roleService.hasAny(['Yönetici', 'Gelen Evrak']));

  // Aktarım sekmesinden Yeniden Dene: evrak güncel bilgileriyle yeniden sıraya girdi
  onTransferRetried(): void {
    this.publishState.set(PublishStatusEnum.AktarimSirasinda);
    this.publishError.set(null);
    this.publishRejection.set(null);
    this.errorsReloadKey.update(k => k + 1);
    this.activeStatus.set(true);
  }

  // ---- Hata Detayı sekmesi ----
  // Atlas hatalarının tam metni (kopyalanabilir). Toast'lar kısa kalır; ayrıntı burada.
  // Aktarım sekmesini görenler görür (yönetici, Gelen Evrak); diğer kullanıcılara neden toast'ta söylenir.
  readonly lastValidation = signal<AtlasEypValidation | null>(null);
  // Yayınla sıraya alınmadan reddedildiyse (eksik bilgi vb.) backend'in nedeni
  readonly publishRejection = signal<string | null>(null);
  // Yayın durumu değişince Hata Detayı verisi yeniden okunur
  readonly errorsReloadKey = signal(0);
  readonly hasTransferError = computed(() =>
    this.publishState() === PublishStatusEnum.AktarimHatali
    || !!this.publishRejection()
    || (!!this.lastValidation() && !this.lastValidation()!.isValid));
  readonly canSeeErrors = computed(() =>
    this.canSeeTransfer() && (this.hasTransferError()
      || this.publishState() === PublishStatusEnum.AktarimSirasinda
      || this.publishState() === PublishStatusEnum.Aktariliyor));

  onValidated(v: AtlasEypValidation): void {
    this.lastValidation.set(v);
  }

  // Yayınla asenkron: sonuç kuyruktan gelir. Evrak sıradayken durum arada bir okunur;
  // Aktarım Hatalı'ya dönünce rozet "Aktarılmadı" olur, Hata Detayı yeniden dolar.
  private static readonly PUBLISH_POLL_MS = 15_000;

  readonly #publishWatch = effect(onCleanup => {
    const state = this.publishState();
    const id = this.loadedDocId();
    if (!id || (state !== PublishStatusEnum.AktarimSirasinda && state !== PublishStatusEnum.Aktariliyor)) return;
    const timer = setInterval(() => {
      this.incomingDocumentService.getIncomingDocumentByDocumentId(id)
        .pipe(catchError(() => of(null)))
        .subscribe(fresh => {
          if (fresh && this.loadedDocId() === id) this.applyPublishState(fresh);
        });
    }, Evrakkayit.PUBLISH_POLL_MS);
    onCleanup(() => clearInterval(timer));
  });

  openUpload(): void {
    const doc = this.loadedDoc();
    if (!doc?.id || this.hasDocument() || !this.canUploadDocument()) return;
    this.uploadDoc.set(doc);
  }

  closeUpload(): void {
    if (this.uploadLoading()) return;
    this.uploadDoc.set(null);
  }

  confirmUpload(file: File): void {
    const doc = this.uploadDoc();
    const userId = this.user()?.id;
    if (!doc?.id || this.uploadLoading()) return;
    if (!userId) {
      this.toast.showToast('Hata', 'Kullanıcı bilgisi alınamadı', 'error');
      return;
    }

    this.uploadLoading.set(true);
    this.uploadFlow.run(doc.id, file, userId).subscribe({
      next: (result) => {
        this.uploadLoading.set(false);
        this.uploadDoc.set(null);

        if (result.transferFailed) {
          this.toast.showToast(
            'Zimmet devri yapılamadı',
            'Belge yüklendi ve evrak kaydı oluşturuldu ancak zimmet devredilemedi. Zimmet ekranından devir yapabilirsiniz.',
            'warning'
          );
        } else {
          this.toast.showToast('Başarılı', 'Belge yüklendi, evrak kaydı oluşturuldu ve zimmet üzerinize geçti.', 'success');
        }

        // Ekran güncel evrağa göre tazelenir: dosya önizlemesi açılır, durum Kayıt
        // Tamamlandı olur ve sonraki "Kaydet" ilk kayıt devrini yeniden tetiklemez.
        this.applyUploadedDocument(result.document);
      },
      error: () => {
        this.uploadLoading.set(false);
        this.toast.showToast('Hata', 'Belge yüklenemedi ya da evrak kaydı güncellenemedi.', 'error');
      }
    });
  }

  private applyDocumentFile(doc: IncomingDocumentModel) {
    this.hasDocument.set(!!doc.documentName);
    if (doc.documentName) this.setPdf(doc.documentName);
  }

  // Yükleme sonrası evrak ekrana yansıtılır ve önizleme açılır. Dosya adı sunucuda
  // asenkron yazılıyorsa (GetById henüz boş dönerse) kısa aralıklarla birkaç kez
  // yeniden sorgulanır.
  private applyUploadedDocument(doc: IncomingDocumentModel, attempt = 0) {
    this.loadedDoc.set(doc);
    this.loadedStatus.set(doc.status);
    this.docStatus.set(doc.status);
    this.applyPublishState(doc);
    this.form.patchValue({ documentName: doc.documentName ?? '' });
    this.formDetail.patchValue({ status: doc.status });
    this.applyDocumentFile(doc);
    // Belge yeni yüklendiyse sayfa sayısı, orijinal no ve tarih belgeden önerilir
    if (doc.documentName) this.suggestFromPdf(doc);

    if (doc.documentName || !doc.id || attempt >= 3) return;

    const documentId = doc.id;
    setTimeout(() => {
      this.incomingDocumentService.getIncomingDocumentByDocumentId(documentId).subscribe(fresh => {
        if (fresh) this.applyUploadedDocument(fresh, attempt + 1);
      });
    }, 1000);
  }

  readonly breadcrumbs = signal<BreadcrumbModel[]>([
    { title: 'Gelen Evraklar', url: '/scanlist', icon: '' },
    { title: 'Evrak Kayıt', url: '/evrakkayit', icon: 'add' }
  ]);

  readonly title = "Gelen Evrak Kayıt";

  readonly securityDegreeOptions = Object.entries(SecurityDegreeLabels).map(([value, label]) => ({
    value: Number(value) as SecurityDegreeEnum,
    label
  }));

  // İvedilik derecesi: Giden Evrak oluşturma ekranındaki combo ile aynı değerler (UrgencyDegreeLabels)
  readonly urgencyDegreeOptions = Object.entries(UrgencyDegreeLabels).map(([value, label]) => ({
    value: Number(value) as UrgencyDegreeEnum,
    label
  }));

  readonly actionRequiredOptions = actionRequiredOptions;

  // Evrak türü: yalnızca Yazı ve Nota seçilir (diğer türler enum'da bilgi amaçlı kalır). Kayıtlı evrağın türü
  // listede yoksa (eski kayıt) seçili görünsün diye seçeneklere eklenir.
  private readonly extraDocumentType = signal<DocumentTypeEnum | null>(null);
  readonly documentTypeOptions = computed(() => incomingDocumentTypeOptions(this.extraDocumentType()));

  // "Diğer Bilgiler" sekmesindeki ek bilgisi: Var / Yok / belirtilmemiş (null)
  readonly hasAttachment = signal<boolean | null>(null);
  readonly attachmentDescriptionLength = signal(0);
  readonly attachmentDescriptionMax = ATTACHMENT_DESCRIPTION_MAX;
  readonly subjectMax = SUBJECT_MAX;

  private documentTransactionService = inject(DocumentTransaction);
  transactionData = signal<DocumentTransactionModel[]>([]);
  transactionLoading = signal(false);


  ngOnInit(): void {
    this.loadAtlasTestMode();
    this.form = this.fb.group({
      id: ['', Validators.required],
      qrCode: [''],
      orginalNo: [''],
      subject: ['', Validators.maxLength(SUBJECT_MAX)],
      nereden: [''],
      nereye: [''],
      documentDate: [''],
      notes: [''],
      documentName: [''],
      externalInstitutionId: new FormControl<ExternalInstitutionModel | null>(null),
      documentTypeId: [null as DocumentTypeEnum | null],
      // Gizlilik ve ivedilik derecesi "Evrak Kayıt" sekmesinde girilir. Gereği/Bilgi evrak
      // düzeyinde değil, "Nereye" listesinde alıcı bazında seçilir (bkz. recipientRows).
      securityDegree: [DETAIL_DEFAULTS.securityDegree],
      urgencyDegree: [DETAIL_DEFAULTS.urgencyDegree],
    });

    this.#destroyRef.onDestroy(() => {
      for (const row of this.recipientRows()) row.sub?.unsubscribe();
      this.closeAttachmentPreview();
    });

    this.formDetail = this.fb.group({
      id: ['', Validators.required],
      status: [''],
      electronicCopy: [DETAIL_DEFAULTS.electronicCopy],
      languageId: [DETAIL_DEFAULTS.languageId],
      pageCount: [''],
      hasAttachment: [null as boolean | null],
      attachmentDescription: ['', Validators.maxLength(ATTACHMENT_DESCRIPTION_MAX)],
      ocrStatus: [{ value: '', disabled: true }],
      release: [{ value: '', disabled: true }]
    });

    // Açıklama kutusu yalnızca "Var" seçiliyken görünür (zoneless: şablon sinyalden okur)
    this.formDetail.controls['hasAttachment'].valueChanges.subscribe(v => this.hasAttachment.set(v ?? null));
    this.formDetail.controls['attachmentDescription'].valueChanges.subscribe(v =>
      this.attachmentDescriptionLength.set((v ?? '').length));

    // Zoneless CD: şablondaki evrak sayısı metni ham form değeri yerine bu sinyalden okunur,
    // böylece patchValue sonrası görünüm güncellenir.
    this.form.controls['qrCode'].valueChanges.subscribe(v => this.documentNo.set(v ?? ''));
    this.form.controls['securityDegree'].valueChanges.subscribe(v =>
      this.selectedSecurityDegree.set(v ?? DETAIL_DEFAULTS.securityDegree));
    this.form.valueChanges.subscribe(() => this.refreshInvalid());
    this.form.controls['documentTypeId'].valueChanges.subscribe(v =>
      this.extraDocumentType.set(extraIncomingDocumentType(v)));

    this.loadDepartments();

    const id = this.incomingDocumentService.currentIncomingDocumentId;
    if (!id) {
      this.router.navigate(['/scanlist']);
      return;
    }

    // QR Okut'tan dosyasız evrakla gelindiyse (işaret okununca silinir)
    const noFileDefaults = this.incomingDocumentService.takeNoFileDefaults();

    if (this.incomingDocumentService.currentIncomingDocumentUpdateType == "1") {
      this.getir(id);
    } else {
      this.loadByQrCode(id, null, noFileDefaults);
    }

  }

  // Evrak numarasıyla yükler. carry: sıradaki evrak taslağı (yalnızca ön kayıttaki evrakın boş alanlarına yazılır)
  private loadByQrCode(id: string, carry: NextDocumentCarry | null, noFileDefaults: boolean) {
    const seq = ++this.loadSeq;
    this.incomingDocumentService.GetByQrCode(id).subscribe(doc => {
      if (!doc || seq !== this.loadSeq) return;

      this.loadedStatus.set(doc.status ?? null);
      this.loadedDoc.set(doc);
      if (doc.status) this.docStatus.set(doc.status);
      this.applyPublishState(doc);

      // Belge yüklenmemiş olsa da kayıt yapılabilir; dosya sonradan eklenebilir.
      // Sıradaki evrak akışında (gizli evrak serisi) her evrakta tekrarlanmasın diye gösterilmez.
      if (!doc.documentName && !carry) {
        this.toast.showToast(
          "Belge henüz taranmamış",
          "Belge dosyası olmadan kayıt yapabilir, dosyayı sonradan yükleyebilirsiniz."
        );
      }

      this.form.patchValue({
        ...doc,
        externalInstitutionId: null,
        documentDate: doc.documentDate?.split('T')[0],
        securityDegree: doc.securityDegree ?? DETAIL_DEFAULTS.securityDegree,
        urgencyDegree: doc.urgencyDegree ?? DETAIL_DEFAULTS.urgencyDegree
      });

      this.applyDocumentFile(doc);

      // Önceki kayıttan taşıma yalnızca ön kayıttaki evraka yapılır; kayıtlı evrakın bilgisine dokunulmaz
      const carried = !!carry && doc.status === INCOMING_STATUS_ON_KAYIT;
      if (carried) this.carriedRecipients = carry.recipients;
      // Kayıtlı (ön kayıt dışı) evrak kendiliğinden yayınlanmaz; memur kontrol edip yayınlar
      if (carry?.publish) {
        if (carried) this.autoPublishPending = true;
        else this.toast.showToast('Evrak zaten kayıtlı', 'Taslaktaki bilgiler aktarılmadı ve yayınlanmadı; evrakı kontrol edin.', 'warning');
      }

      this.loadRecipients(doc.id);
      this.loadAttachments(doc.id);
      this.applyExternalInstitution(doc);

      this.patchDetail(doc);
      if (carried) this.applyCarry(carry, doc);
      // Sıradaki evrakta da Belge Tarihi bugün, Evrak Türü Yazı gelir (alanlar boşsa)
      if (noFileDefaults || carried) this.applyNoFileDefaults();
      this.suggestFromPdf(doc);
    });
  }

  private loadDepartments() {
    this.departmentService.getDepartments().subscribe({
      next: (res) => {
        this.departments.set(res ?? []);
        this.departmentsLoading.set(false);
        this.resolveRecipientDepartments();
      },
      error: (err) => {
        console.error(err);
        this.departmentsLoading.set(false);
        this.toast.showToast("Hata", "Birimler yüklenemedi");
      }
    });
  }

  // ---- Nereye alıcıları ----

  // Mevcut alıcılar GetDistributions'tan okunur (GetById alıcıları döndürmez)
  loadRecipients(documentId: string | null | undefined = this.loadedDoc()?.id) {
    this.setRecipientRows([]);
    this.savedRecipients = [];
    this.recipientsLoadFailed.set(false);
    if (!documentId) return;

    this.recipientsLoading.set(true);
    this.incomingDocumentService.getDistributions(documentId).subscribe({
      next: (list) => {
        // Bu arada başka evrak açıldıysa cevap yok sayılır
        if (this.loadedDoc() && this.loadedDoc()!.id !== documentId) return;
        const rows = (list ?? []).filter(d => !d.isDeleted && d.departmentId);
        this.savedRecipients = rows.map(d => ({
          departmentId: d.departmentId,
          actionRequired: d.actionRequired ?? null,
          notes: d.notes ?? null
        }));
        this.setRecipientRows(rows.map(d => this.createRecipientRow(
          this.departmentOf(d), d.actionRequired ?? DETAIL_DEFAULTS.actionRequired, d.notes ?? null)));
        // Sıradaki evrak: alıcısı olmayan evraka önceki kaydın alıcıları gelir (Kaydet ile yazılır)
        const carried = this.carriedRecipients;
        this.carriedRecipients = null;
        if (carried?.length && !rows.length) {
          this.setRecipientRows(carried.map(r => this.createRecipientRow(
            this.departments().find(x => idKey(x.id) === idKey(r.departmentId)) ?? { id: r.departmentId, name: r.departmentName },
            r.actionRequired)));
        }
        this.recipientsLoading.set(false);
        this.ensureRecipientRow();
        this.runAutoPublish();
      },
      error: (err) => {
        console.error('Alıcılar yüklenemedi:', err);
        this.carriedRecipients = null;
        this.recipientsLoading.set(false);
        this.recipientsLoadFailed.set(true);
        // Alıcılar yazılamayacağı için kendiliğinden yayınlanmaz
        if (this.autoPublishPending) {
          this.autoPublishPending = false;
          this.toast.showToast('Yayınlanmadı', 'Nereye alıcıları okunamadı; evrakı kontrol edip yayınlayın.', 'warning');
        }
      }
    });
  }

  // Birim listesi henüz gelmediyse satır, yanıttaki adla geçici bir kayıtla açılır;
  // liste gelince listedeki kayda bağlanır (bkz. resolveRecipientDepartments).
  private departmentOf(d: IncomingDocumentDistributionModel): DepartmentModel {
    return this.departments().find(x => idKey(x.id) === idKey(d.departmentId))
      ?? { id: d.departmentId, name: d.departmentName || 'Bilinmeyen birim' };
  }

  private resolveRecipientDepartments() {
    for (const row of this.recipientRows()) {
      const current = row.control.value;
      if (!current) continue;
      const found = this.departments().find(x => idKey(x.id) === idKey(current.id));
      if (found && found !== current) row.control.setValue(found);
    }
  }

  private createRecipientRow(department: DepartmentModel | null, actionRequired: boolean, notes: string | null = null): RecipientRow {
    const row: RecipientRow = {
      key: this.nextRecipientKey++,
      control: new FormControl<DepartmentModel | null>(department),
      actionRequired,
      notes,
    };
    // Seçim değişince liste yeni dizi olarak yayınlanır; tekrar ve seçenek hesapları tazelenir
    row.sub = row.control.valueChanges.subscribe(() => this.recipientRows.update(rows => [...rows]));
    return row;
  }

  private setRecipientRows(rows: RecipientRow[]) {
    for (const row of this.recipientRows()) row.sub?.unsubscribe();
    this.recipientRows.set(rows);
  }

  addRecipientRow() {
    if (this.recipientsReadOnly() || this.recipientsLoading() || this.recipientsLoadFailed()) return;
    // İlk birim Gereği, sonradan eklenenler Bilgi gelir (satırda değiştirilebilir)
    const row = this.createRecipientRow(null, this.recipientRows().length ? false : DETAIL_DEFAULTS.actionRequired);
    this.recipientRows.update(rows => [...rows, row]);
  }

  // Nereden'de Tab: odak Nereye'nin birim kutusuna geçer (Seri Kayıt'taki gibi). Alıcı satırı yoksa boş satır
  // açılır; varsa ilk boş satıra, o da yoksa ilk satıra gidilir. Otomatik tamamlama Tab'ı önce işler (vurgulu kurum
  // seçilir), bu dinleyici kabarcıkla sonra çalışır. Shift+Tab ve salt okunur listede tarayıcının sırası geçerli.
  onInstitutionKeydown(event: KeyboardEvent) {
    if (event.key !== 'Tab' || event.shiftKey) return;
    if (this.recipientsReadOnly() || this.recipientsLoading() || this.recipientsLoadFailed()) return;
    event.preventDefault();
    if (!this.recipientRows().length) this.addRecipientRow();
    const rows = this.recipientRows();
    const index = Math.max(0, rows.findIndex(r => !r.control.value?.id));
    // Yeni satır bir sonraki çizimde DOM'a girer
    setTimeout(() => {
      const inputs = document.querySelectorAll<HTMLInputElement>('.ek-recipients .ek-recipient-target input');
      inputs[index]?.focus();
    });
  }

  removeRecipientRow(row: RecipientRow) {
    if (this.recipientsReadOnly()) return;
    row.sub?.unsubscribe();
    this.recipientRows.update(rows => rows.filter(r => r.key !== row.key));
    this.ensureRecipientRow();
  }

  // Düzenlenebilir listede boş mesaj yerine her zaman en az bir "Birim seçiniz" satırı bulunur
  private ensureRecipientRow() {
    if (!this.recipientRows().length) this.addRecipientRow();
  }

  setRecipientAction(row: RecipientRow, actionRequired: boolean) {
    this.recipientRows.update(rows => rows.map(r => r.key === row.key ? { ...r, actionRequired } : r));
  }

  // Formdaki kurallar backend'le aynı: her satırda birim seçili, aynı birim iki kez yok
  private recipientValidationError(): string | null {
    const rows = this.recipientRows();
    if (rows.some(r => !r.control.value?.id)) return RECIPIENT_ERRORS.missing;
    if (this.duplicateRecipientKeys().size) return RECIPIENT_ERRORS.duplicate;
    return null;
  }

  // Update'e gidecek alıcı listesi; liste okunamadıysa ya da salt okunursa undefined
  // (alan gönderilmez, sunucudaki alıcılara dokunulmaz).
  private recipientsPayload(): IncomingDocumentRecipientInput[] | undefined {
    if (this.recipientsReadOnly() || this.recipientsLoading() || this.recipientsLoadFailed()) return undefined;
    return this.recipientRows().map(r => ({
      departmentId: r.control.value!.id,
      actionRequired: r.actionRequired,
      notes: r.notes
    }));
  }

  // Evrak düzeyindeki Gereği/Bilgi backend'de alıcılardan hesaplanır: biri Gereği ise
  // Gereği, hepsi Bilgi ise Bilgi. Alıcısız evrakta yüklenen değer korunur.
  private actionRequiredOf(recipients: IncomingDocumentRecipientInput[]): boolean | null {
    if (!recipients.length) return this.loadedDoc()?.actionRequired ?? null;
    return recipients.some(r => r.actionRequired !== false);
  }

  // ---- Elektronik ekler (PDF) ----
  // Ekler evrakla aynı istekte gitmez: kayıtlı evraka dosya başına ayrı Upload atılır ve
  // Atlas'a giden EYP paketine orderNo sırasıyla eklenir. Fiziki ek bilgisi (Ek Var mı? /
  // ek açıklaması) "Diğer Bilgiler" sekmesinde kalır.
  private readonly attachmentService = inject(IncomingDocumentAttachmentService);
  readonly attachments = signal<IncomingDocumentAttachmentModel[]>([]);
  readonly attachmentsLoading = signal(false);
  readonly attachmentsLoadFailed = signal(false);
  readonly uploadQueue = signal<AttachmentUpload[]>([]);
  readonly reorderingAttachments = signal(false);
  readonly attachmentActionId = signal<string | null>(null);
  readonly editingAttachmentId = signal<string | null>(null);
  readonly editAttachmentName = signal('');
  readonly editAttachmentDescription = signal('');
  readonly attachmentDropActive = signal(false);
  readonly attachmentNameMax = ATTACHMENT_NAME_MAX;
  readonly attachmentDescriptionMaxLen = ELECTRONIC_ATTACHMENT_DESCRIPTION_MAX;
  readonly fileSize = formatFileSize;
  private nextUploadKey = 1;
  readonly trackAttachment = (_: number, a: IncomingDocumentAttachmentModel) => a.id;

  // Atlas kilidindeyken (ve yayın isteği sürerken) ekler yalnızca görüntülenir
  readonly attachmentsReadOnly = computed(() => this.atlasLocked() || this.activeStatus());

  // Yükleme / sıralama / silme sürerken Kaydet ve Yayınla beklenir: yayın, eklerden önce
  // kuyruğa girerse ekler Atlas'a gitmeyebilir.
  readonly attachmentsBusy = computed(() =>
    this.uploadQueue().some(u => u.status !== 'failed')
    || this.reorderingAttachments()
    || this.attachmentActionId() !== null);

  readonly failedUploads = computed(() => this.uploadQueue().filter(u => u.status === 'failed'));

  loadAttachments(documentId: string | null | undefined = this.loadedDoc()?.id) {
    this.attachments.set([]);
    this.attachmentsLoadFailed.set(false);
    this.closeAttachmentPreview();
    if (!documentId) return;

    this.attachmentsLoading.set(true);
    this.attachmentService.getByDocument(documentId, false).subscribe({
      next: (list) => {
        if (this.loadedDoc() && this.loadedDoc()!.id !== documentId) return;
        this.attachments.set(list ?? []);
        this.attachmentsLoading.set(false);
      },
      error: (err) => {
        console.error('Ekler yüklenemedi:', err);
        this.attachmentsLoading.set(false);
        this.attachmentsLoadFailed.set(true);
      }
    });
  }

  onAttachmentFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.queueAttachmentFiles(Array.from(input.files ?? []));
    input.value = '';
  }

  onAttachmentDragOver(event: DragEvent) {
    if (this.attachmentsReadOnly() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.attachmentDropActive.set(true);
  }

  onAttachmentDrop(event: DragEvent) {
    this.attachmentDropActive.set(false);
    if (this.attachmentsReadOnly() || !event.dataTransfer?.files.length) return;
    event.preventDefault();
    this.queueAttachmentFiles(Array.from(event.dataTransfer.files));
  }

  // Dosyalar seçim sırasıyla, tek tek yüklenir (ek sırası seçim sırasını izler). PDF ve 10 MB
  // kontrolü tarayıcıda yapılır: 11 MB'ı aşan istek sunucuda dosya okunmadan reddedilir ve
  // Türkçe hata mesajı dönmez.
  private queueAttachmentFiles(files: File[]) {
    if (!files.length || this.attachmentsReadOnly()) return;
    if (!this.loadedDoc()?.id) {
      this.toast.showToast('Ek yüklenemez', 'Ekler evrak kaydedildikten sonra yüklenebilir.', 'warning');
      return;
    }
    const items: AttachmentUpload[] = files.map(file => {
      const error = attachmentFileError(file);
      return { key: this.nextUploadKey++, file, status: error ? 'failed' : 'pending', error };
    });
    this.uploadQueue.update(q => [...q, ...items]);
    this.processUploadQueue();
  }

  private processUploadQueue() {
    const queue = this.uploadQueue();
    if (queue.some(u => u.status === 'uploading')) return;
    const next = queue.find(u => u.status === 'pending');
    const documentId = this.loadedDoc()?.id;
    const userId = this.user()?.id;
    if (!next || !documentId) return;
    if (!userId) {
      this.toast.showToast('Hata', 'Kullanıcı bilgisi alınamadı', 'error');
      return;
    }

    this.setUploadStatus(next.key, 'uploading');
    this.attachmentService.upload(documentId, next.file, userId).subscribe({
      next: (attachment) => {
        this.uploadQueue.update(q => q.filter(u => u.key !== next.key));
        if (attachment) this.attachments.update(list => [...list, attachment]);
        this.markHasAttachment();
        this.processUploadQueue();
      },
      error: (err) => {
        console.error('Ek yüklenemedi:', err);
        this.setUploadStatus(next.key, 'failed', incomingErrorMessage(err, 'Ek yüklenemedi.'));
        this.processUploadQueue();
      }
    });
  }

  private setUploadStatus(key: number, status: AttachmentUpload['status'], error: string | null = null) {
    this.uploadQueue.update(q => q.map(u => u.key === key ? { ...u, status, error } : u));
  }

  retryUpload(item: AttachmentUpload) {
    if (attachmentFileError(item.file) || this.attachmentsReadOnly()) return;
    this.setUploadStatus(item.key, 'pending');
    this.processUploadQueue();
  }

  dismissUpload(item: AttachmentUpload) {
    this.uploadQueue.update(q => q.filter(u => u.key !== item.key));
  }

  canRetryUpload(item: AttachmentUpload): boolean {
    return !attachmentFileError(item.file);
  }

  // Backend yükleme sonrası hasAttachment'ı true yapar; form da işaretlenir, aksi halde
  // "Diğer Bilgiler" kaydında hasAttachment: false gidip evrak "ek yok" görünür.
  private markHasAttachment() {
    if (this.formDetail.controls['hasAttachment'].value !== true) {
      this.formDetail.patchValue({ hasAttachment: true });
    }
    const doc = this.loadedDoc();
    if (doc && doc.hasAttachment !== true) this.loadedDoc.set({ ...doc, hasAttachment: true });
  }

  // Sürükle-bırak sıralama: liste hemen yeni sırasıyla gösterilir, yeri değişen her ek için
  // yeni sıra numarasıyla ayrı Update atılır (backend sıraları kendisi kaydırmaz).
  dropAttachment(event: CdkDragDrop<IncomingDocumentAttachmentModel[]>) {
    if (this.attachmentsReadOnly() || this.reorderingAttachments() || event.previousIndex === event.currentIndex) return;
    const list = [...this.attachments()];
    moveItemInArray(list, event.previousIndex, event.currentIndex);
    const changed = list
      .map((a, i) => ({ a, orderNo: i + 1 }))
      .filter(x => x.a.orderNo !== x.orderNo);
    this.attachments.set(list.map((a, i) => ({ ...a, orderNo: i + 1 })));
    if (!changed.length) return;

    this.reorderingAttachments.set(true);
    concat(...changed.map(x => this.attachmentService.update({ id: x.a.id, orderNo: x.orderNo }))).subscribe({
      error: (err) => {
        console.error('Ek sırası kaydedilemedi:', err);
        this.reorderingAttachments.set(false);
        this.toast.showToast('Sıra kaydedilemedi', incomingErrorMessage(err, 'Ek sırası güncellenemedi.'), 'error');
        this.loadAttachments();
      },
      complete: () => this.reorderingAttachments.set(false)
    });
  }

  startEditAttachment(a: IncomingDocumentAttachmentModel) {
    if (this.attachmentsReadOnly()) return;
    this.editingAttachmentId.set(a.id);
    this.editAttachmentName.set(a.name ?? '');
    this.editAttachmentDescription.set(a.description ?? '');
  }

  cancelEditAttachment() {
    this.editingAttachmentId.set(null);
  }

  saveEditAttachment(a: IncomingDocumentAttachmentModel) {
    const name = this.editAttachmentName().trim();
    const description = this.editAttachmentDescription().trim();
    if (!name) {
      this.toast.showToast('Ek adı', 'Ek adı boş olamaz!', 'warning');
      return;
    }
    if (name.length > ATTACHMENT_NAME_MAX) {
      this.toast.showToast('Ek adı', `Ek adı en fazla ${ATTACHMENT_NAME_MAX} karakter olabilir`, 'warning');
      return;
    }
    if (description.length > ELECTRONIC_ATTACHMENT_DESCRIPTION_MAX) {
      this.toast.showToast('Ek açıklaması', `Ek açıklaması en fazla ${ELECTRONIC_ATTACHMENT_DESCRIPTION_MAX} karakter olabilir`, 'warning');
      return;
    }
    if (name === a.name && description === (a.description ?? '')) {
      this.editingAttachmentId.set(null);
      return;
    }

    this.attachmentActionId.set(a.id);
    // description: "" açıklamayı temizler
    this.attachmentService.update({ id: a.id, name, description }).subscribe({
      next: (updated) => {
        this.attachments.update(list => list.map(x => x.id === a.id ? { ...x, ...(updated ?? { name, description }) } : x));
        this.attachmentActionId.set(null);
        this.editingAttachmentId.set(null);
      },
      error: (err) => {
        this.attachmentActionId.set(null);
        this.toast.showToast('Ek güncellenemedi', incomingErrorMessage(err, 'Ek bilgileri kaydedilemedi.'), 'error');
      }
    });
  }

  removeAttachment(a: IncomingDocumentAttachmentModel) {
    if (this.attachmentsReadOnly()) return;
    const userId = this.user()?.id;
    if (!userId) {
      this.toast.showToast('Hata', 'Kullanıcı bilgisi alınamadı', 'error');
      return;
    }
    this.toast.showSwal('Eki Sil', `"${a.name}" eki silinsin mi? Ek, Atlas'a gidecek pakete de eklenmez.`, 'Sil', () => {
      this.attachmentActionId.set(a.id);
      this.attachmentService.remove(a.id, userId).subscribe({
        next: () => {
          this.attachmentActionId.set(null);
          this.attachments.update(list => list.filter(x => x.id !== a.id));
          if (this.previewAttachment()?.id === a.id) this.closeAttachmentPreview();
          // Son elektronik ek silinince backend "Ek var" bilgisini değiştirmez
          if (!this.attachments().length && this.formDetail.controls['hasAttachment'].value === true) {
            this.toast.showToast('Ek silindi',
              "Evrakta başka (fiziki) ek yoksa Diğer Bilgiler sekmesinde \"Ek Var mı?\" alanını güncelleyin.", 'info');
          } else {
            this.toast.showToast('Ek silindi', `"${a.name}" kaldırıldı.`, 'success');
          }
        },
        error: (err) => {
          this.attachmentActionId.set(null);
          this.toast.showToast('Ek silinemedi', incomingErrorMessage(err, 'Ek kaldırılamadı.'), 'error');
        }
      });
    });
  }

  // ---- Ek önizleme: sağ panelde ana belgenin yerine gösterilir ----
  // Dosya blob olarak alınır (Download ileride token isteyecek; doğrudan adres verilmez).
  readonly previewAttachment = signal<IncomingDocumentAttachmentModel | null>(null);
  readonly previewLoading = signal(false);
  private readonly previewBlobUrl = signal<string | null>(null);
  readonly previewUrl = computed<SafeResourceUrl | null>(() => {
    const url = this.previewBlobUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url + '#zoom=80') : null;
  });
  private previewSub?: Subscription;

  // Başlıkta ekin güncel adı ve sırası (yeniden adlandırma / sıralama sonrası da doğru kalır)
  readonly previewInfo = computed(() => {
    const p = this.previewAttachment();
    if (!p) return null;
    const i = this.attachments().findIndex(x => x.id === p.id);
    return { a: i >= 0 ? this.attachments()[i] : p, no: i >= 0 ? i + 1 : '' };
  });

  showAttachment(a: IncomingDocumentAttachmentModel) {
    if (this.previewAttachment()?.id === a.id) return;
    this.closeAttachmentPreview();
    this.previewAttachment.set(a);
    this.previewLoading.set(true);
    this.previewSub = this.attachmentService.download(a.id).subscribe({
      next: (blob) => {
        this.previewBlobUrl.set(URL.createObjectURL(blob));
        this.previewLoading.set(false);
      },
      error: (err) => {
        console.error('Ek açılamadı:', err);
        this.closeAttachmentPreview();
        this.toast.showToast('Ek açılamadı', 'Ek dosyası bulunamadı.', 'error');
      }
    });
  }

  closeAttachmentPreview() {
    this.previewSub?.unsubscribe();
    const url = this.previewBlobUrl();
    if (url) URL.revokeObjectURL(url);
    this.previewBlobUrl.set(null);
    this.previewAttachment.set(null);
    this.previewLoading.set(false);
  }

  openAttachmentInNewTab(a: IncomingDocumentAttachmentModel) {
    this.attachmentService.openInNewTab(a).subscribe({
      error: () => this.toast.showToast('Ek açılamadı', 'Ek dosyası bulunamadı.', 'error')
    });
  }

  downloadAttachment(a: IncomingDocumentAttachmentModel) {
    this.attachmentService.saveToDisk(a).subscribe({
      error: () => this.toast.showToast('Ek indirilemedi', 'Ek dosyası bulunamadı.', 'error')
    });
  }


  displayInstitution(inst: ExternalInstitutionModel): string {
    return inst?.name ?? '';
  }

  setPdf(fileName: string) {
    this.clearPdf();
    if (!fileName) return;

    this.pdfSub = this.incomingDocumentService.getPdfFile(fileName).subscribe({
      next: async res => {
        if (!await isPdfBlob(res.body)) {
          this.toast.showToast('Evrak açılamadı', 'Evrakın dosyası PDF değil ya da boş.', 'error');
          return;
        }
        this.pdfBlobUrl.set(pdfObjectUrl(res.body!));
        this.isPdfReady.set(true);
      },
      error: err => this.toast.showToast('Evrak açılamadı',
        err?.status === 404 ? 'Evrakın dosyası sunucuda bulunamadı.'
          : err?.status === 401 ? 'Oturum süresi dolmuş olabilir, sayfayı yenileyin.'
          : `Belge açılamadı${err?.status ? ' (' + err.status + ')' : ''}.`, 'error')
    });
  }

  private clearPdf(): void {
    this.pdfSub?.unsubscribe();
    this.isPdfReady.set(false);
    const url = this.pdfBlobUrl();
    if (url) URL.revokeObjectURL(url);
    this.pdfBlobUrl.set(null);
  }

  saveDetail() {
    if (this.formDetail.controls['attachmentDescription'].hasError('maxlength')) {
      this.toast.showToast("Ek açıklaması çok uzun", `Ek açıklaması en fazla ${ATTACHMENT_DESCRIPTION_MAX} karakter olabilir.`, "warning");
      return;
    }
    if (!this.formDetail.valid) {
      this.toast.showToast("Eksik bilgi var", "Lütfen gerekli alanları doldurun");
      return;
    }

    const userId = this.user()?.id;
    if (!userId) {
      this.toast.showToast("Hata", "Kullanıcı bilgisi alınamadı", "error");
      return;
    }
    const raw = this.formDetail.value;

    // Ek açıklaması yalnızca "Var" seçiliyken gönderilir. "Yok" seçilince sunucu açıklamayı
    // kendisi siler; belirtilmemişse (null) alan gönderilmez ve mevcut değer korunur.
    const hasAttachment: boolean | null = raw.hasAttachment ?? null;
    const attachmentDescription = hasAttachment === true
      ? (raw.attachmentDescription ?? '').trim()
      : hasAttachment === false ? '' : null;

    const formData: IncomingDocumentModel = {
      ...raw,
      hasAttachment,
      attachmentDescription,
      // Evrak Kayıt sekmesine taşınan alanlar detay güncellemesinde de gönderilir;
      // aksi halde Update bu alanları boşaltabilir.
      securityDegree: this.form.value.securityDegree,
      urgencyDegree: this.form.value.urgencyDegree,
      // Alıcılar (recipients) ve departmentId gönderilmez: sunucudaki "Nereye" listesine
      // dokunulmaz. Gereği/Bilgi, kayıtlı alıcılardan hesaplanan değerle korunur.
      actionRequired: this.actionRequiredOf(this.savedRecipients),
      userId: userId
    };

    const saveObs = this.incomingDocumentService.updateIncomingDocument(formData);

    saveObs.subscribe({
      next: () => {
        const msg = formData.id ? "Belge detay bilgileri başarıyla güncellendi." : "Güncellendi";
        this.toast.showToast("Başarılı", msg);
      },
      error: (err) => {
        console.error(err);
        this.toast.showToast("Kayıt Başarısız", "Belge kaydedilirken bir hata oluştu.");
      }
    });
  }

  // ---- Zorunlu alanlar ----
  // Kaydet ve Kaydet/Yayınla öncesi Evrak Kayıt sekmesindeki tüm alanlar dolu olmalı; eksikse kayıt yapılmaz,
  // eksik alanlar pencerede listelenir. Pencere kapanınca ilk eksik alana odaklanılır. İlk denemeden sonra eksik
  // alanlar turuncu çerçeveyle işaretlenir; alan doldukça işaret kalkar (evrak değişince sıfırlanır).
  readonly missingFields = signal<string[] | null>(null);
  private missingFocusId: string | null = null;
  readonly invalidKeys = signal<ReadonlySet<RequiredKey>>(new Set());
  private showRequired = false;

  private missingRequired(): { key: RequiredKey; label: string; focusId: string | null }[] {
    const v = this.form.getRawValue();
    const missing: { key: RequiredKey; label: string; focusId: string | null }[] = [];
    if (!v.securityDegree) missing.push({ key: 'securityDegree', label: 'Gizlilik Derecesi', focusId: 'ek-security' });
    if (!v.documentTypeId) missing.push({ key: 'documentTypeId', label: 'Evrak Türü', focusId: 'belgeTuru' });
    if (!v.documentDate) missing.push({ key: 'documentDate', label: 'Evrak Tarihi', focusId: 'belgeTarihi' });
    if (!v.urgencyDegree) missing.push({ key: 'urgencyDegree', label: 'İvedilik Derecesi', focusId: 'ivedilik' });
    if (!v.orginalNo?.toString().trim()) missing.push({ key: 'orginalNo', label: 'Orjinal Belge No', focusId: 'orjBelge' });
    if (!v.subject?.trim()) missing.push({ key: 'subject', label: 'Konusu', focusId: 'konusu' });
    // "Dilekçe / Talep" kurumunun kimliği -1; seçilmedi = null / 0
    const institutionId = v.externalInstitutionId?.id;
    if (institutionId === null || institutionId === undefined || institutionId === 0) {
      missing.push({ key: 'institution', label: 'Nereden', focusId: null });
    }
    const rows = this.recipientRows();
    if (!rows.some(r => r.control.value?.id)) missing.push({ key: 'recipients', label: 'Nereye (en az bir birim)', focusId: null });
    else if (rows.some(r => !r.control.value?.id)) missing.push({ key: 'recipients', label: 'Nereye (birimi seçilmemiş satır var)', focusId: null });
    return missing;
  }

  // Form ya da alıcılar değişince turuncu işaretler güncellenir (yalnızca bir kayıt denemesinden sonra)
  private refreshInvalid() {
    if (!this.showRequired) return;
    this.invalidKeys.set(new Set(this.missingRequired().map(m => m.key)));
  }

  readonly #invalidOnRecipients = effect(() => {
    this.recipientRows();
    this.refreshInvalid();
  });

  private resetRequired() {
    this.showRequired = false;
    this.invalidKeys.set(new Set());
  }

  // Eksik varsa pencereyi açar, alanları işaretler ve false döner
  private checkRequired(): boolean {
    const missing = this.missingRequired();
    this.showRequired = missing.length > 0;
    this.invalidKeys.set(new Set(missing.map(m => m.key)));
    if (!missing.length) return true;
    this.missingFocusId = missing[0].focusId;
    this.missingFields.set(missing.map(m => m.label));
    setTimeout(() => document.querySelector<HTMLButtonElement>('#ek-missing-ok')?.focus());
    return false;
  }

  closeMissing() {
    this.missingFields.set(null);
    const id = this.missingFocusId;
    this.missingFocusId = null;
    if (id) setTimeout(() => document.getElementById(id)?.focus());
  }

  // Alıcılar yerleşince (form da dolmuş olur) taslaktan istenen yayın başlatılır
  private runAutoPublish() {
    if (!this.autoPublishPending) return;
    this.autoPublishPending = false;
    setTimeout(() => {
      this.publish.set(true);
      this.save();
    });
  }

  save() {
    // Sıradaki evrak taslağında kaydedilecek evrak henüz açılmadı: Kaydet/Yayınla numarayı açıp yayınlar,
    // Enter ile örtük gönderim (gizli Kaydet) bir şey yapmaz
    if (this.nextOpen()) {
      if (this.publish() && this.checkRequired()) this.publishNext();
      return;
    }
    if (!this.checkRequired()) return;
    if (!this.form.valid) {
      this.toast.showToast("Eksik bilgi var", "Lütfen gerekli alanları doldurun");
      return;
    }

    const raw = this.form.value;

    const userId = this.user()?.id;
    if (!userId) {
      this.toast.showToast("Hata", "Kullanıcı bilgisi alınamadı", "error");
      return;
    }

    // Ek yükleme / sıralama bitmeden kaydedilmez: yayın eklerden önce kuyruğa girerse ekler Atlas'a gitmeyebilir
    if (this.attachmentsBusy()) {
      this.toast.showToast("Bekleyiniz", "Ek işlemleri tamamlanınca kaydedebilirsiniz.", "warning");
      return;
    }
    if (this.recipientsLoading()) {
      this.toast.showToast("Bekleyiniz", "Nereye alıcıları yükleniyor.", "warning");
      return;
    }
    const recipients = this.recipientsPayload();
    const recipientError = recipients ? this.recipientValidationError() : null;
    if (recipientError) {
      this.toast.showToast("Nereye", recipientError, "warning");
      return;
    }

    const publishing = this.publish();
    // Yayınla sırasında butonlar hemen kilitlenir (çift tıklamada evrak iki kez sıraya girmesin)
    if (publishing) this.activeStatus.set(true);

    // departmentId gönderilmez: "Nereye" artık recipients listesidir. recipients undefined ise
    // (alıcılar okunamadı / salt okunur) alan gönderilmez ve sunucudaki alıcılara dokunulmaz.
    const formData: IncomingDocumentModel = {
      ...raw,
      externalInstitutionId: raw.externalInstitutionId?.id ?? null,
      ...(recipients ? { recipients } : { actionRequired: this.actionRequiredOf(this.savedRecipients) }),
      userId: userId,
      status: INCOMING_STATUS_KAYIT,
      // Oluşturan kullanıcı yalnızca ilk kayıtta yazılır; güncellemede değişmez.
      ...(raw.id ? {} : { createdUserId: userId }),
    };

    // İlk kayıt mı: evrak Ön Kayıt durumundan çıkıyorsa zimmet kayıt yapan personele devredilir
    const isFirstRegistration = !!formData.id && this.loadedStatus() === INCOMING_STATUS_ON_KAYIT;

    // Yayınla, Update'e status 6 gönderir: backend evrakın akış durumuna dokunmaz, yayın
    // durumunu (submissionStatus) Aktarım Sırasında yapar. Ön Kayıt'taki evrak bu yüzden
    // önce Kayıt Tamamlandı (2) olarak kaydedilir, ardından yayına gönderilir.
    // İlk kayıtta Kaydet adımı başarılı olup yayın reddedilirse evrak yine Kayıt Tamamlandı'dır
    let registered = false;
    let saveObs: Observable<unknown>;
    // Hata mesajı (ör. alıcı doğrulaması) backend'in Errors / Message alanından ekranda gösterilir
    if (!formData.id) {
      saveObs = publishing
        ? this.incomingDocumentService.createAndPublishIncomingDocument(formData)
        : this.incomingDocumentService.createIncomingDocument(formData, false);
    } else if (!publishing) {
      saveObs = this.incomingDocumentService.updateIncomingDocument(formData, false);
    } else {
      const publishRequest = this.incomingDocumentService.publishIncomingDocument(formData);
      saveObs = isFirstRegistration
        ? this.incomingDocumentService.updateIncomingDocument(formData, false).pipe(
            tap(() => registered = true),
            switchMap(() => publishRequest))
        : publishRequest;
    }

    // Yayınla akış durumunu değiştirmez; Ön Kayıt'tan çıkan evrak Kayıt Tamamlandı olur
    const nextStatus = publishing && !isFirstRegistration
      ? (this.loadedStatus() ?? INCOMING_STATUS_KAYIT)
      : INCOMING_STATUS_KAYIT;

    // Hata Detayı'nda isteğin süresi de yazılır: uzun bekleyip boş dönen istek ara katman zaman aşımıdır
    const startedAt = performance.now();
    saveObs.subscribe({
      next: () => {

        let msg = formData.id ? "Belge başarıyla güncellendi." : "Başarılı";

        if (publishing)
          msg = formData.id ? "Belge güncellendi, Atlas'a aktarım sırasına alındı." : "Başarılı";

        this.toast.showToast("Başarılı", msg);

        if (recipients) this.markRecipientsSaved(recipients);
        this.docStatus.set(nextStatus);
        this.formDetail.patchValue({ status: nextStatus });
        if (publishing) {
          this.publishState.set(PublishStatusEnum.AktarimSirasinda);
          this.publishError.set(null);
          this.publishRejection.set(null);
          this.errorsReloadKey.update(k => k + 1);
        }

        // Aynı ekranda tekrar kaydedilirse devir yeniden tetiklenmez
        this.loadedStatus.set(nextStatus);

        if (isFirstRegistration && formData.id) {
          this.transferAllocationToMe(formData.id, userId);
        }

        // Yayına alınan evraktan sonra form sıradaki evrak taslağına döner
        if (publishing) this.openNext(this.documentNo().trim());
      },
      error: (err) => {
        console.error(err);
        if (publishing) this.activeStatus.set(false);

        if (registered && formData.id) {
          if (recipients) this.markRecipientsSaved(recipients);
          this.docStatus.set(INCOMING_STATUS_KAYIT);
          this.formDetail.patchValue({ status: INCOMING_STATUS_KAYIT });
          this.loadedStatus.set(INCOMING_STATUS_KAYIT);
          this.transferAllocationToMe(formData.id, userId);
        }

        if (publishing) {
          // Backend eksik bilgiyi açıklar (ör. "Evrak Atlas'a aktarılamaz: Konu girilmemiş.").
          // Yeni evrak bu durumda hiç kaydedilmez; form açık kalır, eksik doldurulup tekrar Yayınla denir.
          const reason = incomingErrorMessage(err, "Evrak Atlas'a aktarım sırasına alınamadı.");
          const title = registered ? "Kaydedildi, aktarılmadı" : ATLAS_NOT_TRANSFERRED;
          // Yönetici nedenin tamamını Hata Detayı sekmesinde görür (kopyalanabilir); toast kısa kalır.
          // Diğer kullanıcılar sekmeyi görmediği için neden toast'ta kalır.
          if (this.canSeeTransfer()) {
            // Hata Detayı'nda HTTP durumu ve ham cevap da görünür (yedek mesaj tek başına teşhis ettirmez)
            const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
            const call = formData.id ? 'PUT api/IncomingDocuments/Update' : 'POST api/IncomingDocuments/Create';
            this.publishRejection.set(httpErrorDetail(err, "Evrak Atlas'a aktarım sırasına alınamadı.")
              + `\n\nİstek: ${call}${registered ? ' (kayıt adımı başarılı, yayın adımı)' : ''} · ${seconds} sn sürdü`
              + ` · ${new Date().toLocaleString('tr-TR')}`);
            this.toast.showToast(title, "Ayrıntılar Hata Detayı sekmesinde.", "error");
          } else {
            this.toast.showToast(title, reason, "error");
          }
          return;
        }
        this.toast.showToast("Kayıt Başarısız",
          incomingErrorMessage(err, "Belge kaydedilirken bir hata oluştu."), "error");
      }
    });
  }

  // Kaydedilen alıcı listesi sunucudakiyle aynıdır; evrağın Gereği/Bilgi değeri de bundan hesaplanır
  private markRecipientsSaved(recipients: IncomingDocumentRecipientInput[]) {
    this.savedRecipients = recipients;
    const doc = this.loadedDoc();
    if (doc) this.loadedDoc.set({ ...doc, actionRequired: this.actionRequiredOf(recipients) });
  }

  // İlk kayıtta zimmet devri: ön kaydı yapan personelin üzerindeki zimmet, kaydı
  // tamamlayan personele Devir (2) olarak geçer; zimmet zaten bu kullanıcıdaysa dokunulmaz.
  private transferAllocationToMe(documentId: string, userId: string) {
    this.allocationService.transferToUser(documentId, userId).subscribe({
      next: (transferred) => {
        if (transferred) this.toast.showToast("Zimmet", "Evrak zimmeti üzerinize devredildi.", "success");
      },
      error: (err) => {
        console.error(err);
        this.toast.showToast(
          "Zimmet devri yapılamadı",
          "Belge kaydedildi ancak zimmet devredilemedi. Zimmet ekranından devir yapabilirsiniz.",
          "warning"
        );
      }
    });
  }


  getir(id: string) {
    this.incomingDocumentService.getIncomingDocumentByDocumentId(id).subscribe(doc => {
      if (!doc) return;

      this.loadedStatus.set(doc.status ?? null);
      this.loadedDoc.set(doc);

      this.form.patchValue({
        ...doc,
        externalInstitutionId: null,
        documentDate: doc.documentDate?.split('T')[0],
        securityDegree: doc.securityDegree ?? DETAIL_DEFAULTS.securityDegree,
        urgencyDegree: doc.urgencyDegree ?? DETAIL_DEFAULTS.urgencyDegree
      });

      if (doc.status) this.docStatus.set(doc.status);
      this.applyPublishState(doc);

      this.applyDocumentFile(doc);

      this.loadRecipients(doc.id);
      this.loadAttachments(doc.id);
      this.applyExternalInstitution(doc);

      this.patchDetail(doc);
      this.suggestFromPdf(doc);

    });
  }

  // "Diğer Bilgiler" formunu belgeden doldurur; backend'de boş olan alanlar varsayılanla gelir.
  // Belgesiz kayıt varsayılanları (Evrak Türü Yazı, Belge Tarihi bugün, Orjinal Belge No "-", Konu Fiziki Evrak): yalnızca boş ve düzenlenebilir alana yazılır (yayınlanmış evrakta alanlar
  // kilitli olduğundan dokunulmaz; daha önce girilmiş tür / tarih korunur)
  private applyNoFileDefaults(includeSubject = true) {
    const type = this.form.get('documentTypeId');
    if (type?.enabled && !type.value) type.setValue(DocumentTypeEnum.Yazi);  // null ya da 0: girilmemiş

    const date = this.form.get('documentDate');
    if (date?.enabled && !date.value) {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      date.setValue(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
    }

    const orginalNo = this.form.get('orginalNo');
    if (orginalNo?.enabled && !String(orginalNo.value ?? '').trim()) orginalNo.setValue(NO_FILE_ORIGINAL_NO);

    const subject = this.form.get('subject');
    if (includeSubject && subject?.enabled && !subject.value?.trim()) subject.setValue(NO_FILE_SUBJECT);
  }

  private patchDetail(doc: IncomingDocumentModel) {
    this.formDetail.patchValue({
      id: doc.id,
      languageId: doc.languageId ?? DETAIL_DEFAULTS.languageId,
      electronicCopy: doc.electronicCopy ?? DETAIL_DEFAULTS.electronicCopy,
      pageCount: doc.pageCount,
      hasAttachment: doc.hasAttachment ?? null,
      attachmentDescription: doc.attachmentDescription ?? '',
      ocrStatus: doc.ocrStatus,
      release: doc.release,
      status: doc.status,
    });
  }

  // Seçili kurum evraktaki id ve cevaptaki adla kurulur (liste beklenmez)
  private applyExternalInstitution(doc: IncomingDocumentModel) {
    const id = doc.externalInstitutionId;
    if (id === null || id === undefined) return;
    this.externalInstitutionControl.setValue({ id, name: doc.externalInstitutionName || '', type: 0 });
  }


  private formatDateForInput(dateString?: string): string {
    if (!dateString) return '';
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return '';
    return date.toISOString().split('T')[0];
  }

  getOcrStatusText(): string {
    const value = this.formDetail.get('ocrStatus')?.value;

    switch (value) {
      case 0: return 'Bekliyor';
      case 1: return 'Tamamlandı';
      case 2: return 'Hatalı';
      default: return 'Bekliyor';
    }
  }

  // Evrakın akış durumu (DocumentStatusEnum). Yayın ayrı alanda (submissionStatus) tutulur.
  // Eski kayıtlarda kalmış 6 / 10 (yayın) değerleri akış olarak Kayıt Tamamlandı sayılır.
  getStatusText(value: number | null | undefined = this.formDetail.get('status')?.value): string {
    switch (value) {
      case 1: return 'Ön Kayıt';
      case 2: return 'Kayıt Tamamlandı';
      case 3: return 'Teslim Edildi';
      case 4: return 'Eşleştirme';
      case 5: return 'OCR';
      case 6:
      case 10: return 'Kayıt Tamamlandı';
      default: return '-';
    }
  }

  // İşlem Takip sekmesindeki DURUM değeri: ekrandaki güncel akış durumu
  durumText(): string {
    return this.getStatusText(this.docStatus());
  }
  getSecurityDegreeText(): string {
    const value = this.form.get('securityDegree')?.value;
    return this.securityDegreeOptions.find(opt => opt.value === value)?.label ?? '-';
  }

  // YAYIN çipi: Atlas'a yayın durumu (submissionStatus etiketleri)
  getReleaseText(): string {
    return this.publishState() === PublishStatusEnum.AktarimHatali
      ? ATLAS_NOT_TRANSFERRED
      : PublishStatusLabels[this.publishState()];
  }

  // İşlem Takip sekmesi: durum özet çipleri için renk sınıfı (metne göre belirlenir).
  statusChipClass(): string {
    const text = this.durumText();
    if (text === 'Teslim Edildi') return 'chip-success';
    if (text === 'Kayıt Tamamlandı') return 'chip-warning';
    if (text === 'Ön Kayıt') return 'chip-info';
    return 'chip-muted';
  }

  ocrChipClass(): string {
    const text = this.getOcrStatusText();
    if (text === 'Tamamlandı') return 'chip-success';
    if (text === 'Hatalı') return 'chip-danger';
    return 'chip-warning';
  }

  releaseChipClass(): string {
    switch (this.publishState()) {
      case PublishStatusEnum.Yayinlandi: return 'chip-success';
      case PublishStatusEnum.AktarimSirasinda:
      case PublishStatusEnum.Aktariliyor: return 'chip-warning';
      case PublishStatusEnum.AktarimHatali: return 'chip-danger';
      default: return 'chip-muted';
    }
  }

  // İşlem geçmişi zaman çizelgesi: işlem tipine göre ikon ve renk.
  private readonly transactionIconMap: Record<number, string> = {
    1: 'save',
    3: 'edit_note',
    6: 'contract_edit',
    7: 'task_alt',
    8: 'document_scanner',
    9: 'assured_workload',
    18: 'verified',
    19: 'cloud_off',
    20: 'attach_file_add',
    21: 'link_off',
  };

  private readonly transactionColorMap: Record<number, string> = {
    1: 'transaction-dot-info',
    3: 'transaction-dot-info',
    6: 'transaction-dot-secondary',
    7: 'transaction-dot-success',
    8: 'transaction-dot-warning',
    9: 'transaction-dot-secondary',
    18: 'transaction-dot-success',
    19: 'transaction-dot-danger',
    20: 'transaction-dot-info',
    21: 'transaction-dot-secondary',
  };

  transactionIcon(type: number): string {
    return this.transactionIconMap[type] ?? 'history';
  }

  transactionIconClass(type: number): string {
    return this.transactionColorMap[type] ?? 'transaction-dot-secondary';
  }

  loadTransactions() {
    const docId = this.form.value.id; // formdaki documentId
    if (!docId) return;

    this.transactionLoading.set(true);
    this.documentTransactionService.getTransactionsByDocumentId(docId).subscribe({
      next: (res) => this.transactionData.set(res),
      error: (err) => console.error(err),
      complete: () => this.transactionLoading.set(false)
    });
  }

  get data() { return computed(() => this.transactionData() ?? []); }
  get loading() { return computed(() => this.transactionLoading()); }

}
