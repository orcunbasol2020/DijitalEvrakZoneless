import { ChangeDetectionStrategy, Component, HostListener, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse, httpResource } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { from, of } from 'rxjs';
import { catchError, concatMap, map, toArray } from 'rxjs/operators';
import { FlexiToastService } from 'flexi-toast';
import GenericModel from '../../../components/generic-model/generic-model';
import { AppSettingModel, AppSettingsService, SESSION_TIMEOUT_KEY } from '../../services/app-settings';
import { AtlasDocumentNumberService, AtlasNumberStock, atlasErrorMessage } from '../../services/atlas-document-number';
import { ATLAS_LIVE_CONFIRM, ATLAS_TEST_MODE_KEY, AtlasTransferService, AtlasTransferStats } from '../../services/atlas-transfer';
import { Common } from '../../services/common';
import { AutoAllocationCoverageModel, AutoAllocationService } from '../../services/auto-allocation';

/** Yayında otomatik zimmet anahtarı; altında sorumlusu olmayan genel müdürlük uyarısı gösterilir */
const AUTO_ALLOCATE_KEY = 'AutoAllocateOnPublish';

type FieldKind = 'text' | 'email' | 'url' | 'textarea' | 'bool' | 'int' | 'choice';

interface ChoiceOption {
  value: string;
  label: string;
}

/** Bir değere geçmeden önce sorulan onay */
interface ConfirmDef {
  /** Onay isteyen değer (ör. "true", Canlı için "false") */
  value: string;
  title: string;
  text: string;
  button: string;
}

type GroupId = 'general' | 'scan' | 'zimmet' | 'deliveryReminder' | 'smtp' | 'atlas' | 'atlasTransfer' | 'session' | 'other';

interface SettingDef {
  key: string;
  group: GroupId;
  label: string;
  kind: FieldKind;
  /** Boş bırakılamaz (sayı ve true/false ayarları her zaman zorunlu) */
  required?: boolean;
  min?: number;
  max?: number;
  /** Sayı alanının birimi (sn, saat) */
  unit?: string;
  /** Backend açıklaması gelmezse gösterilen yardım metni */
  hint?: string;
  /** Alanın altında ayrıca gösterilen uyarı / not */
  note?: string;
  /** Metin alanı yalnızca rakam içerebilir (ör. DETSİS kodu) */
  digitsOnly?: boolean;
  /** Metin alanı sunucu adı / IP'dir: http:// ve :port yazılmaz */
  hostName?: boolean;
  /** Metin alanı virgülle ayrılmış alan adlarıdır (@ ve http:// olmadan) */
  domainList?: boolean;
  /** Uyarı tonunda not (ör. henüz açılmaması gereken ayar) */
  warn?: boolean;
  /** Bu değere geçmeden önce onay penceresi */
  confirm?: ConfirmDef;
  /** İki ya da daha çok seçenekli düğme (kind: 'choice'); ilki varsayılandır */
  options?: ChoiceOption[];
}

interface GroupDef {
  id: GroupId;
  /** Sekmedeki kısa ad */
  nav: string;
  title: string;
  sub: string;
  icon: string;
  note?: string;
}

/** Ekranda gösterilen alan: tanım + sunucudaki kayıt + taslak değer ve doğrulama */
interface FieldView {
  def: SettingDef;
  setting: AppSettingModel;
  value: string;
  dirty: boolean;
  error: string | null;
  saveError: string | null;
  updatedAt: Date | null;
}

const MAX_LENGTH = 2000;
const WORK_START = 'ZimmetReminderWorkStartHour';
const WORK_END = 'ZimmetReminderWorkEndHour';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/\S+$/i;
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

const GROUPS: GroupDef[] = [
  { id: 'general', nav: 'Genel', title: 'Genel Bilgiler', sub: '"Hakkında" ekranı ve destek bilgisi', icon: 'info' },
  { id: 'scan', nav: 'Taranan Belgeler', title: 'Taranan Belgelerin Otomatik Aktarımı', sub: 'Sunucudaki klasörden belgelerin içeri alınması', icon: 'folder_open' },
  {
    id: 'zimmet', nav: 'Zimmet', title: 'Zimmet Onayı ve Hatırlatmalar', sub: 'Kurum içi devir / teslim onayı ve hatırlatma e-postaları', icon: 'notifications_active',
    note: 'Hatırlatmalar yalnızca hafta içi ve aşağıdaki mesai saatleri arasında, sunucu saatine göre gönderilir.',
  },
  {
    id: 'deliveryReminder', nav: 'Teslim Hatırlatma', title: 'Teslim Hatırlatma E-postası',
    sub: 'Teslim alınmayı bekleyen evrakı olan birime gönderilen bilgilendirme', icon: 'mail',
  },
  {
    id: 'smtp', nav: 'E-posta (SMTP)', title: 'E-posta (SMTP)', sub: 'Sunucudan gönderilen e-postaların bağlantı ayarları', icon: 'outgoing_mail',
    note: 'Gönderim için e-posta gönderimi açık, sunucu ve gönderen adresi dolu olmalı. Değişiklik bir sonraki gönderimde geçerli olur.',
  },
  { id: 'atlas', nav: 'Atlas Numara Havuzu', title: 'Atlas Evrak Numarası Havuzu', sub: 'QR kod numaralarının Atlas\'tan alınması', icon: 'qr_code_2' },
  { id: 'atlasTransfer', nav: 'Atlas Aktarımı', title: 'Atlas\'a Aktarım', sub: 'Yayınlanan evrakların EYP olarak Atlas\'a gönderilmesi', icon: 'cloud_upload' },
  { id: 'session', nav: 'Oturum', title: 'Oturum Güvenliği', sub: 'İşlem yapılmayan oturumların otomatik kapanması', icon: 'lock_clock' },
  { id: 'other', nav: 'Diğer', title: 'Diğer Ayarlar', sub: 'Bu ekranda henüz özel alanı olmayan ayarlar', icon: 'tune' },
];

const DEFS: SettingDef[] = [
  { key: 'ApplicationName', group: 'general', label: 'Uygulama adı', kind: 'text', required: true },
  { key: 'SupportEmail', group: 'general', label: 'Destek e-postası', kind: 'email' },
  { key: 'SupportPhone', group: 'general', label: 'Destek telefonu', kind: 'text' },
  { key: 'AnnouncementMessage', group: 'general', label: 'Duyuru mesajı', kind: 'textarea' },

  { key: 'ScanImportEnabled', group: 'scan', label: 'Otomatik aktarım', kind: 'bool' },
  {
    key: 'ScanImportFolderPath', group: 'scan', label: 'Klasör yolu', kind: 'text', required: true,
    note: 'Sunucudaki klasörün yolu, kendi bilgisayarınızdaki değil. Klasör yoksa aktarım uyarı vermeden durur.',
  },
  { key: 'ScanImportIntervalSeconds', group: 'scan', label: 'Kontrol aralığı', kind: 'int', min: 10, unit: 'sn' },
  {
    key: 'SerialRegistrationLeaseMinutes', group: 'other', label: 'Seri Kayıt kilit süresi', kind: 'int', min: 1, max: 60, unit: 'dk',
    hint: 'Seri Kayıt\'ta açılan belge bu süre boyunca diğer personele gösterilmez; süre dolunca "Kilidi Aç" ile devralınabilir.',
  },

  {
    key: AUTO_ALLOCATE_KEY, group: 'zimmet', label: 'Yayında otomatik zimmet', kind: 'bool',
    hint: 'Yayınlanan evrak birincil Gereği biriminin Birim Evrak Sorumlusuna zimmetlensin',
    note: 'Kişi, Kullanıcılar → Birim Sorumluları ekranında genel müdürlük için seçilen otomatik zimmet kişisidir; '
      + 'seçilmemişse sorumlulardan aktif zimmeti en az olana gider. Kapatınca yayından sonra evrak kaydı yapanda kalır.',
  },
  { key: 'ZimmetApprovalRequired', group: 'zimmet', label: 'Alıcı onayı gereksin', kind: 'bool', hint: 'Kurum içi devir / teslimde alıcının onayı gereksin mi' },
  { key: 'ZimmetReminderEnabled', group: 'zimmet', label: 'Hatırlatmalar', kind: 'bool' },
  { key: 'ZimmetReminderIntervalHours', group: 'zimmet', label: 'Hatırlatma aralığı', kind: 'int', min: 1, unit: 'saat' },
  {
    key: 'ZimmetReminderEscalateAfter', group: 'zimmet', label: 'Devredene gecikme bildirimi', kind: 'int', min: 0,
    note: '0 girilirse devredene gecikme bildirimi gönderilmez.',
  },
  { key: WORK_START, group: 'zimmet', label: 'Mesai başlangıcı', kind: 'int', min: 0, max: 23, unit: 'saat' },
  { key: WORK_END, group: 'zimmet', label: 'Mesai bitişi', kind: 'int', min: 1, max: 24, unit: 'saat' },

  {
    key: 'DeliveryReminderMinIntervalMinutes', group: 'deliveryReminder', label: 'Tekrar gönderim aralığı', kind: 'int',
    min: 0, max: 1440, unit: 'dk', note: 'Aynı birime bu süre dolmadan yeni hatırlatma gönderilemez; 0 girilirse sınır yoktur.',
  },
  {
    key: 'DeliveryReminderAppUrl', group: 'deliveryReminder', label: 'Teslim alma bağlantısı', kind: 'url',
    note: 'Doluysa e-postanın sonuna bağlantı olarak eklenir (ör. https://…/teslim-alma).',
  },
  {
    key: 'DeliveryReminderAllowedEmailDomains', group: 'deliveryReminder', label: 'Elle alıcı alan adları', kind: 'text',
    domainList: true,
    note: 'Alıcı bulunamayan birimde elle girilebilecek adreslerin alan adları, virgülle ayrılmış (ör. mfa.gov.tr). '
      + 'Birebir eşleşir, alt alan adı kabul edilmez. Boşsa elle giriş kapalıdır.',
  },

  { key: 'SmtpEnabled', group: 'smtp', label: 'E-posta gönderimi', kind: 'bool' },
  { key: 'SmtpHost', group: 'smtp', label: 'SMTP sunucusu', kind: 'text', hostName: true, hint: 'Sunucu adı ya da IP, ör. smtp.kurum.gov.tr' },
  { key: 'SmtpPort', group: 'smtp', label: 'Port', kind: 'int', min: 1, max: 65535 },
  { key: 'SmtpEnableSsl', group: 'smtp', label: 'SSL / TLS', kind: 'bool' },
  {
    key: 'SmtpUserName', group: 'smtp', label: 'Kullanıcı adı', kind: 'text',
    note: 'Boşsa kimlik doğrulamasız gönderilir. Parola bu ekranda tutulmaz; sunucu yapılandırmasında (Smtp__Password) verilir.',
  },
  { key: 'SmtpFromAddress', group: 'smtp', label: 'Gönderen adresi', kind: 'email' },
  { key: 'SmtpFromName', group: 'smtp', label: 'Gönderen adı', kind: 'text' },
  {
    key: 'SmtpTestRecipientOverride', group: 'smtp', label: 'Test alıcısı', kind: 'email', warn: true,
    note: 'Doluysa tüm e-postalar yalnızca bu adrese gider. Canlı ortamda boş bırakılmalı.',
  },

  {
    key: 'AtlasNumberPoolEnabled', group: 'atlas', label: 'Havuzu otomatik doldur', kind: 'bool', warn: true,
    note: 'Açılınca stok azaldıkça Barkod Servisi\'nden gerçek numaralar alınır. Kapalıyken de Etiket Oluştur\'da havuz '
      + 'yetmezse numara alınır. Alınan numaralar geri verilemez.',
  },
  {
    key: 'AtlasNumberPoolMinStock', group: 'atlas', label: 'En az stok', kind: 'int', min: 1,
    note: 'Tek dolum en az 64 numara getirir. Günlük tüketimden ve bir dolumda gelen adetten (sayfa × 64) büyük tutulmalı.',
  },
  {
    key: 'AtlasNumberPoolBatchSize', group: 'atlas', label: 'Tek seferde alınan sayfa', kind: 'int', min: 1, max: 50, unit: 'sayfa',
    note: '1 sayfa = 64 numara (ör. 2 sayfa = 128 numara). Alınan numaralar geri verilemez.',
  },
  { key: 'AtlasNumberPoolIntervalSeconds', group: 'atlas', label: 'Stok kontrol aralığı', kind: 'int', min: 30, unit: 'sn' },
  {
    key: 'AtlasNumberPoolEnforced', group: 'atlas', label: 'Yalnızca havuz numarasıyla evrak aç', kind: 'bool', warn: true,
    confirm: {
      value: 'true', title: 'Yalnızca havuz numarasıyla evrak aç açılsın mı?', button: 'Aç',
      text: 'Açıldığında gelen evrak yalnızca Atlas havuzundaki numarayla açılabilir. Havuza geçiş tamamlanmadıysa '
        + 'evrak kaydı durabilir. Değişiklik "Kaydet" ile geçerli olur.',
    },
    note: 'Açıkken gelen evrak yalnızca havuzdaki numarayla açılabilir. Geçiş tamamlanınca açılmalı.',
  },

  {
    key: 'AtlasTransferEnabled', group: 'atlasTransfer', label: 'Otomatik aktarım', kind: 'bool',
    note: 'Kapalıyken sıradaki evraklar yalnızca Evrak Aktarım sayfasındaki "Şimdi Çalıştır" ile gönderilir.',
  },
  {
    key: ATLAS_TEST_MODE_KEY, group: 'atlasTransfer', label: 'Hedef servis', kind: 'choice', warn: true,
    options: [{ value: 'true', label: 'Test' }, { value: 'false', label: 'Canlı' }],
    hint: 'Test: paket Atlas test servisinde yalnızca kontrol edilir, Atlas\'ta evrak oluşmaz. Canlı: evrak Atlas\'a kaydedilir.',
    note: 'Test\'te uygun bulunan evrak Yayınlanmadı\'ya döner; Canlı\'ya geçildikten sonra yeniden Yayınla\'nmalıdır. '
      + 'Değişiklik bir sonraki aktarım turunda geçerli olur.',
    confirm: { value: 'false', title: 'Canlı servise geçilsin mi?', text: ATLAS_LIVE_CONFIRM, button: 'Canlı\'ya geç' },
  },
  { key: 'AtlasTransferIntervalSeconds', group: 'atlasTransfer', label: 'Kontrol aralığı', kind: 'int', min: 10, unit: 'sn' },
  { key: 'AtlasTransferBatchSize', group: 'atlasTransfer', label: 'Bir turda aktarılan', kind: 'int', min: 1, max: 100 },
  { key: 'AtlasTransferMaxTryCount', group: 'atlasTransfer', label: 'En fazla deneme', kind: 'int', min: 1, max: 20 },
  {
    key: 'AtlasEypRecipientKkk', group: 'atlasTransfer', label: 'Bakanlık KKK (DETSİS) kodu', kind: 'text', required: true, digitsOnly: true,
    hint: 'EYP dağıtım listesine yazılır. Boşken aktarım çalışmaz, evraklar kuyrukta bekler.',
  },
  { key: 'AtlasEypRecipientName', group: 'atlasTransfer', label: 'Bakanlık adı', kind: 'text', required: true },

  {
    key: SESSION_TIMEOUT_KEY, group: 'session', label: 'Boşta kalma süresi', kind: 'int', min: 0, max: 480, unit: 'dk',
    hint: 'Bu süre boyunca işlem yapılmazsa oturum kapanır; 0 girilirse kapanmaz.',
  },
];

const DEF_BY_KEY = new Map(DEFS.map(d => [d.key, d]));

function isTrue(value: string | null | undefined): boolean {
  return (value ?? '').trim().toLowerCase() === 'true';
}

/**
 * Backend'in yanıtı: { Errors: ["<doğrulama mesajı>"], StatusCode } — Errors[0] olduğu gibi gösterilir
 * (ör. "Sayfa sayısı 1 ile 50 arasında olmalıdır…"). Eski yanıtlarda alan adı ("Key" / "Value") gelebilir.
 */
function saveErrorMessage(err: unknown): string {
  const body = (err as HttpErrorResponse)?.error;
  const errors: string[] = body?.Errors ?? body?.errors ?? [];
  const first = errors.find(e => typeof e === 'string' && e.trim());
  if (first === 'Key') return 'Bu ayar sunucuda tanınmıyor, kaydedilemedi.';
  if (first === 'Value') return 'Değer sunucu kurallarına uymadığı için kaydedilemedi.';
  return first ?? 'Kaydedilemedi, lütfen tekrar deneyin.';
}

/**
 * Uygulama ayarları (yalnızca Yönetici). Üstte grup sekmeleri, altında seçili grubun alanları. Değişiklikler
 * gruplar arasında korunur; tek "Kaydet" ile, yalnızca değişen ayarlar için ve her biri ayrı istekle
 * gönderilir; kaydedildiği an geçerli olur.
 */
@Component({
  imports: [GenericModel, RouterLink],
  templateUrl: './app-settings.html',
  // Kart iskeleti ve sayaç hapı (st-*) Ayarlar sayfasıyla ortak
  styleUrls: ['../settings/settings.css', './app-settings.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class AppSettings {
  readonly #service = inject(AppSettingsService);
  readonly #atlas = inject(AtlasDocumentNumberService);
  readonly #transfer = inject(AtlasTransferService);
  readonly #common = inject(Common);
  readonly #toast = inject(FlexiToastService);

  // ---- Yayında otomatik zimmet: sorumlusu olmayan genel müdürlükler (uç yoksa uyarı çıkmaz) ----
  readonly autoAllocateKey = AUTO_ALLOCATE_KEY;
  readonly #autoAllocation = inject(AutoAllocationService);
  readonly coverageResult = httpResource<AutoAllocationCoverageModel[]>(() => this.#autoAllocation.coverageUrl);
  readonly coverageMissing = computed(() =>
    this.coverageResult.hasValue() ? (this.coverageResult.value() ?? []).filter(c => c.officerCount === 0) : []);
  /** Uyarıda ilk birkaç GM'nin kısa adı; fazlası "+n" */
  readonly coverageMissingNames = computed(() => {
    const list = this.coverageMissing();
    const names = list.slice(0, 6).map(c => c.departmentShortName || c.departmentName);
    return names.join(', ') + (list.length > 6 ? ` +${list.length - 6}` : '');
  });

  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly saving = signal(false);

  readonly #settings = signal<AppSettingModel[]>([]);
  /** Kaydedilmemiş değerler (anahtar → yeni değer) */
  readonly #drafts = signal<Map<string, string>>(new Map());
  /** Son kayıtta sunucunun reddettiği ayarlar (anahtar → mesaj) */
  readonly #saveErrors = signal<Map<string, string>>(new Map());

  readonly stock = signal<AtlasNumberStock | null>(null);
  /** Atlas aktarım kuyruğu özeti; hatalı evrak varsa grup başlığında listeye bağlantı */
  readonly transferStats = signal<AtlasTransferStats | null>(null);

  /** Onay bekleyen değişiklik (ör. havuz zorunluluğunu açma, Canlı servise geçiş) */
  readonly pendingConfirm = signal<{ field: FieldView; confirm: ConfirmDef } | null>(null);

  /** Elle havuz doldurma: onay penceresi, istek sürüyor mu, son sonuç (mesaj tam gösterilir) */
  readonly refillConfirm = signal(false);
  readonly refilling = signal(false);
  readonly refillResult = signal<{ error: boolean; message: string } | null>(null);

  readonly fields = computed<FieldView[]>(() => {
    const drafts = this.#drafts();
    const saveErrors = this.#saveErrors();
    const views = this.#settings().map(setting => {
      const def = DEF_BY_KEY.get(setting.key) ?? { key: setting.key, group: 'other' as GroupId, label: setting.key, kind: 'text' as FieldKind };
      const original = this.#normalize(def, setting.value);
      const value = drafts.has(setting.key) ? drafts.get(setting.key)! : original;
      return {
        def,
        setting,
        value,
        dirty: value !== original,
        error: null as string | null,
        saveError: saveErrors.get(setting.key) ?? null,
        updatedAt: this.#parseUtc(setting.updateDate),
      };
    });

    // Mesai bitişi başlangıçtan büyük olmalı; backend bunu denetlemediği için yalnızca burada
    const byKey = new Map(views.map(v => [v.def.key, v]));
    for (const view of views) view.error = this.#validate(view);
    const start = byKey.get(WORK_START);
    const end = byKey.get(WORK_END);
    if (start && end && !start.error && !end.error && Number(end.value) <= Number(start.value)) {
      end.error = 'Mesai bitişi, başlangıç saatinden büyük olmalı. Aksi halde hiç hatırlatma gönderilmez.';
    }
    return views;
  });

  readonly groups = computed(() => {
    const fields = this.fields();
    const order = new Map(DEFS.map((d, i) => [d.key, i]));
    return GROUPS
      .map(group => {
        const groupFields = fields
          .filter(f => f.def.group === group.id)
          .sort((a, b) => (order.get(a.def.key) ?? 999) - (order.get(b.def.key) ?? 999) || a.def.key.localeCompare(b.def.key));
        // Grubun aç / kapa anahtarı (ör. SmtpEnabled): sekmede Açık / Kapalı olarak görünür
        const toggle = groupFields.find(f => f.def.kind === 'bool' && f.def.key.endsWith('Enabled'));
        return {
          ...group,
          fields: groupFields,
          dirty: groupFields.filter(f => f.dirty).length,
          invalid: groupFields.some(f => f.error || f.saveError),
          enabled: toggle ? isTrue(toggle.value) : null,
        };
      })
      .filter(g => g.fields.length > 0);
  });

  // ---- Sekmeler: seçili grup adres çubuğunda (?bolum=smtp), yenilemede ve paylaşılan bağlantıda korunur ----
  readonly #router = inject(Router);
  readonly #route = inject(ActivatedRoute);
  readonly #requestedGroup = signal<string | null>(this.#route.snapshot.queryParamMap.get('bolum'));

  readonly activeGroup = computed(() => {
    const groups = this.groups();
    return groups.find(g => g.id === this.#requestedGroup()) ?? groups.at(0) ?? null;
  });

  selectGroup(id: GroupId): void {
    this.#requestedGroup.set(id);
    this.#router.navigate([], { queryParams: { bolum: id }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  readonly dirtyCount = computed(() => this.fields().filter(f => f.dirty).length);
  /**
   * Kaydı engelleyen hatalı alanlar: yalnızca kaydedilecek (değişen) alanlar. Başka sekmede önceden hatalı duran,
   * dokunulmamış bir alan (ör. boş zorunlu alan) gönderilmediği için kaydı engellemez; sekmesinde işaretli kalır.
   * Mesai bitişi istisna: başlangıç değişince bitişin hatası o değişiklikten doğar.
   */
  readonly invalidCount = computed(() => {
    const fields = this.fields();
    const startDirty = fields.some(f => f.def.key === WORK_START && f.dirty);
    return fields.filter(f => f.error && (f.dirty || (f.def.key === WORK_END && startDirty))).length;
  });
  readonly canSave = computed(() => !this.saving() && this.dirtyCount() > 0 && this.invalidCount() === 0);

  constructor() {
    this.reload();
  }

  reload(): void {
    this.loading.set(true);
    this.failed.set(false);
    this.#service.getAll().subscribe({
      next: list => {
        this.#settings.set(list ?? []);
        this.loading.set(false);
      },
      error: () => {
        this.failed.set(true);
        this.loading.set(false);
      },
    });
    this.#refreshStock();
    this.#transfer.getStats().pipe(catchError(() => of(null))).subscribe(stats => this.transferStats.set(stats));
  }

  // ---- Alan girişleri ----

  setValue(field: FieldView, value: string): void {
    const original = this.#normalize(field.def, field.setting.value);
    this.#drafts.update(map => {
      const next = new Map(map);
      if (value === original) next.delete(field.def.key);
      else next.set(field.def.key, value);
      return next;
    });
    this.#clearSaveError(field.def.key);
  }

  onInput(field: FieldView, event: Event): void {
    this.setValue(field, (event.target as HTMLInputElement | HTMLTextAreaElement).value);
  }

  onToggle(field: FieldView, event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = input.checked ? 'true' : 'false';
    if (this.#needsConfirm(field, value)) {
      // Onaylanana kadar eski değerde kalır
      input.checked = !input.checked;
      this.pendingConfirm.set({ field, confirm: field.def.confirm! });
      return;
    }
    this.setValue(field, value);
  }

  selectChoice(field: FieldView, value: string): void {
    if (value === field.value || this.saving()) return;
    if (this.#needsConfirm(field, value)) {
      this.pendingConfirm.set({ field, confirm: field.def.confirm! });
      return;
    }
    this.setValue(field, value);
  }

  #needsConfirm(field: FieldView, value: string): boolean {
    return field.def.confirm?.value === value;
  }

  isOn(field: FieldView): boolean {
    return isTrue(field.value);
  }

  acceptConfirm(): void {
    const pending = this.pendingConfirm();
    if (pending) this.setValue(pending.field, pending.confirm.value);
    this.pendingConfirm.set(null);
  }

  cancelConfirm(): void {
    this.pendingConfirm.set(null);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.pendingConfirm()) this.cancelConfirm();
    this.refillConfirm.set(false);
  }

  // ---- Havuzu elle doldur ----

  askRefill(): void {
    if (!this.refilling()) this.refillConfirm.set(true);
  }

  /** Alınan numaralar geri verilemez: istek sürerken düğme kapalı, ikinci istek gönderilmez. */
  refill(): void {
    this.refillConfirm.set(false);
    if (this.refilling()) return;
    this.refilling.set(true);
    this.refillResult.set(null);
    this.#atlas.refill().subscribe({
      next: r => {
        // ran=true ve added=0: servis hatası (mesajda takip kodu olabilir)
        this.refillResult.set({ error: r.ran && r.added === 0, message: r.message });
        this.refilling.set(false);
        this.#refreshStock();
      },
      error: err => {
        this.refillResult.set({ error: true, message: atlasErrorMessage(err, 'Havuz doldurulamadı, lütfen tekrar deneyin.') });
        this.refilling.set(false);
        this.#refreshStock();
      },
    });
  }

  #refreshStock(): void {
    this.#atlas.getStock().pipe(catchError(() => of(null))).subscribe(stock => this.stock.set(stock));
  }

  discard(): void {
    this.#drafts.set(new Map());
    this.#saveErrors.set(new Map());
  }

  // ---- Kaydet ----

  save(): void {
    if (!this.canSave()) return;
    const userId = this.#common.user()?.id;
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return;
    }

    const changed = this.#orderForSave(this.fields().filter(f => f.dirty));
    this.saving.set(true);
    this.#saveErrors.set(new Map());

    // Sırayla gönderilir (mesai saatlerinin sırası önemli); biri hata verirse diğerleri yine denenir
    from(changed).pipe(
      concatMap(field =>
        this.#service.update(field.def.key, field.value, userId).pipe(
          map(() => ({ key: field.def.key, error: null as string | null })),
          catchError(err => of({ key: field.def.key, error: saveErrorMessage(err) })),
        )
      ),
      toArray(),
    ).subscribe(results => {
      const failed = results.filter(r => r.error);
      const savedKeys = new Set(results.filter(r => !r.error).map(r => r.key));

      this.#drafts.update(drafts => {
        const next = new Map(drafts);
        for (const key of savedKeys) next.delete(key);
        return next;
      });
      this.#saveErrors.set(new Map(failed.map(r => [r.key, r.error!])));
      this.saving.set(false);

      if (failed.length) {
        const names = failed.map(r => DEF_BY_KEY.get(r.key)?.label ?? r.key).join(', ');
        this.#toast.showToast('Hata', `Kaydedilemeyen ayarlar: ${names}`, 'error');
      }

      // Son güncelleme zamanlarını tazelemek için listeyi yeniden al (taslaklar korunur)
      if (savedKeys.size) {
        this.#service.getAll().subscribe({ next: list => this.#settings.set(list ?? []) });
        if (results.some(r => r.key.startsWith('AtlasNumberPool') && !r.error)) {
          this.#refreshStock();
        }
      }
    });
  }

  /** Mesai saatleri birlikte değiştiyse: ileri alınıyorsa önce bitiş, geri alınıyorsa önce başlangıç. */
  #orderForSave(changed: FieldView[]): FieldView[] {
    const start = changed.find(f => f.def.key === WORK_START);
    const end = changed.find(f => f.def.key === WORK_END);
    if (!start || !end) return changed;

    const forward = Number(start.value) >= Number(start.setting.value);
    const pair = forward ? [end, start] : [start, end];
    const rest = changed.filter(f => f !== start && f !== end);
    return [...rest, ...pair];
  }

  // ---- Yardımcılar ----

  #normalize(def: SettingDef, value: string | null | undefined): string {
    if (def.kind === 'bool') return isTrue(value) ? 'true' : 'false';
    if (def.kind === 'choice' && def.options?.length) {
      // Tanınmayan / boş değer varsayılan (ilk) seçenek sayılır
      const text = (value ?? '').trim().toLowerCase();
      return def.options.find(o => o.value === text)?.value ?? def.options[0].value;
    }
    return value ?? '';
  }

  #validate(view: FieldView): string | null {
    const { def } = view;
    const value = view.value;
    if (def.kind === 'bool' || def.kind === 'choice') return null;
    if (value.length > MAX_LENGTH) return `En fazla ${MAX_LENGTH} karakter olabilir.`;

    if (def.kind === 'int') {
      const text = value.trim();
      if (!text) return 'Boş bırakılamaz.';
      if (!/^-?\d+$/.test(text)) return 'Tam sayı olmalı.';
      const n = Number(text);
      if (def.min != null && def.max != null && (n < def.min || n > def.max)) return `${def.min} ile ${def.max} arasında olmalı.`;
      if (def.min != null && n < def.min) return `En az ${def.min} olmalı.`;
      if (def.max != null && n > def.max) return `En fazla ${def.max} olabilir.`;
      return null;
    }

    if (def.required && !value.trim()) return 'Boş bırakılamaz.';
    if (def.digitsOnly && value.trim() && !/^\d+$/.test(value.trim())) return 'Yalnızca rakam girilebilir.';
    if (def.hostName && value.trim() && !HOST_RE.test(value.trim())) return 'Yalnızca sunucu adı ya da IP girin (http:// ve :port olmadan).';
    if (def.domainList && value.trim()) {
      const bad = value.split(',').map(d => d.trim()).find(d => !d || !HOST_RE.test(d) || !d.includes('.'));
      if (bad !== undefined) return `Geçersiz alan adı${bad ? `: ${bad}` : ''}. Virgülle ayrılmış alan adları girin (ör. mfa.gov.tr).`;
    }
    if (def.kind === 'email' && value.trim() && !EMAIL_RE.test(value.trim())) return 'Geçerli bir e-posta adresi girin.';
    if (def.kind === 'url' && value.trim() && !URL_RE.test(value.trim())) return 'http:// ya da https:// ile başlayan tam adres girin.';
    return null;
  }

  #clearSaveError(key: string): void {
    if (!this.#saveErrors().has(key)) return;
    this.#saveErrors.update(map => {
      const next = new Map(map);
      next.delete(key);
      return next;
    });
  }

  /** updateDate UTC gelir; saat dilimi eki yoksa Z eklenir. */
  #parseUtc(value?: string | null): Date | null {
    if (!value) return null;
    const iso = /Z|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value}Z`;
    const date = new Date(iso);
    return isNaN(date.getTime()) ? null : date;
  }

  helpText(field: FieldView): string | null {
    return field.setting.description || field.def.hint || null;
  }

  formatDate(date: Date): string {
    return date.toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

}
