import { DepartmentId } from '../models/ids';
import { Injectable, inject, signal } from '@angular/core';
import { HttpService } from './http';
import { IncomingDocumentDistributionModel, IncomingDocumentModel } from '../models/incoming-document/incoming-document.model';
import { IncomingDocumentPreRegisterModel } from '../models/incoming-document/incomingdocument-pregister.model';
import { IncomingDocumentTodayStats } from '../models/dashboard/IncomingDocumentTodayStats.model';
import { catchError, firstValueFrom, forkJoin, map, of } from 'rxjs';
import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { IncomingDocumentLast30DaysStats } from '../models/dashboard/IncomingDocument30DaysStats.model';
import { IncomingDocumentPendingScanStats } from '../models/dashboard/IncomingDocumentPendingScanStats.model';
import { IncomingDocumentOcrQueueStats } from '../models/dashboard/IncomingDocumentOcrQueueStats.model';

// Gelen evrak akış durumları (backend DocumentStatusEnum): 1 Ön Kayıt, 2 Kayıt Tamamlandı,
// 3 Teslim Edildi (zimmet Teslim Alındı olunca backend yazar), 4 Eşleştirme, 5 Ocr.
// Evrak Kayıt ekranındaki "Kaydet" 2 yazar. Yayın durumu ayrı alandadır (submissionStatus,
// bkz. models/publishstatus.model.ts): Update'e status 6 gönderilmesi "Yayınla" isteğidir,
// backend status'a dokunmaz ve submissionStatus'u Aktarım Sırasında (2) yapar.
export const INCOMING_STATUS_ON_KAYIT = 1;
export const INCOMING_STATUS_KAYIT = 2;
export const INCOMING_STATUS_PUBLISH_REQUEST = 6;

// errors: ["..."] (ErrorMiddleware) ya da { alan: ["..."] } (ASP.NET ProblemDetails, model bağlama 400)
function collectErrors(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    if (value.trim()) out.push(value.trim());
  } else if (Array.isArray(value)) {
    value.forEach(v => collectErrors(v, out));
  } else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      const before = out.length;
      collectErrors(v, out);
      // ProblemDetails alan adı ($.recipients[0] gibi) hangi alanın bağlanamadığını söyler
      for (let i = before; i < out.length; i++) out[i] = `${key}: ${out[i]}`;
    }
  }
}

/**
 * Hata yanıtındaki backend mesajı: ErrorMiddleware { Message } / { Errors: [...] } ya da
 * ProblemDetails { title, detail, errors: { alan: [...] } }; hiçbiri yoksa fallback.
 */
export function incomingErrorMessage(err: unknown, fallback: string): string {
  const body = (err as HttpErrorResponse)?.error;
  if (!body || typeof body !== 'object') return fallback;
  const errors: string[] = [];
  collectErrors(body.Errors ?? body.errors, errors);
  return body.Message || body.message || errors.join(' ') || body.detail || body.title || fallback;
}

/**
 * Teşhis için hatanın tamamı: HTTP durumu, uç, okunan mesaj ve ham gövde (kırpılmadan).
 * Hata Detayı gibi kopyalanıp iletilecek yerlerde kullanılır; toast'ta incomingErrorMessage kalır.
 */
export function httpErrorDetail(err: unknown, fallback: string): string {
  if (!(err instanceof HttpErrorResponse)) {
    return err instanceof Error ? err.message || fallback : fallback;
  }
  const lines: string[] = [];
  const message = incomingErrorMessage(err, '');
  lines.push(message || fallback);

  const status = err.status === 0
    ? 'HTTP 0: sunucudan cevap alınamadı (bağlantı kesildi, zaman aşımı ya da CORS)'
    : `HTTP ${err.status}${err.statusText ? ' ' + err.statusText : ''}`;
  lines.push('', status + (err.url ? ` · ${err.url}` : ''));

  const body = err.error;
  if (body != null && body !== '') {
    let raw: string;
    if (typeof body === 'string') raw = body.trim();
    else {
      try { raw = JSON.stringify(body, null, 2); } catch { raw = String(body); }
    }
    if (raw && raw !== message) lines.push('', 'Sunucu cevabı:', raw);
  } else if (err.status !== 0) {
    lines.push('', 'Sunucu cevabı boş.');
  }
  return lines.join('\n');
}

// Hata mesajını ekran kendisi gösterecekse genel "Sunucu Hatası" toast'ı atlanır
const skipErrorToast = () => ({ context: new HttpContext().set(SKIP_ERROR_TOAST, true) });

@Injectable({ providedIn: 'root' })
export class IncomingDocumentService {

  private httpService = inject(HttpService);
  // Blob indirmeleri (HttpService responseType desteklemez)
  readonly #http = inject(HttpClient);
  private baseUrl = 'api/IncomingDocuments/';

  // 📌 Detay ekranı için seçili incoming document
  private selectedIncomingDocumentId = signal<string | null>(null);
  setSelectedIncomingDocument(id: string) {
    this.selectedIncomingDocumentId.set(id);
  }
  clearSelectedIncomingDocument() {
    this.selectedIncomingDocumentId.set(null);
  }
  get currentIncomingDocumentId(): string | null {
    return this.selectedIncomingDocumentId();
  }

  //zimmet ekranı icin setlenen documentId
  private zimmetDocumentId = signal<string | null>(null);
  setZimmetIncomingDocument(id: string) { this.zimmetDocumentId.set(id); }
  get currentZimmetDocumentId(): string | null { return this.zimmetDocumentId(); }
  clearZimmetIncomingDocument() { this.zimmetDocumentId.set(null); }

  // QR Okut > "Belge Yüklemeden Kayda Geç": Evrak Kayıt açılınca boş Evrak Türü (Yazı), Belge Tarihi (bugün), Orjinal Belge No (-) ve Konu (Fiziki Evrak)
  // doldurulur. Evrak Kayıt okuyunca işareti siler (takeNoFileDefaults); başka yoldan açılışta etkisi olmaz.
  private noFileDefaults = false;
  requestNoFileDefaults() { this.noFileDefaults = true; }
  takeNoFileDefaults(): boolean {
    const value = this.noFileDefaults;
    this.noFileDefaults = false;
    return value;
  }

  // QR ekranından geçiş için update tipi (id mi documentId mi)
  private incomingDocumentUpdateType = signal<string | null>(null);
  private incomingDocumentSearchType = signal<string | null>(null);


  setIncomingDocumentUpdateType(type: string) {
    this.incomingDocumentUpdateType.set(type);
  }
  get currentIncomingDocumentUpdateType(): string | null {
    return this.incomingDocumentUpdateType();
  }
  setIncomingDocumentSearchType(type: string | null) {
    this.incomingDocumentSearchType.set(type);
  }
  get currentIncomingDocumentSearchType(): string | null {
    return this.incomingDocumentSearchType();
  }

  // GET ALL (resource)
  // includeSubDepartments: birim sorumlusunun genel müdürlük kapsamı (bkz. DepartmentScopeService)
  getAllIncomingDocuments(departmentId?: DepartmentId | null, includeSubDepartments = false) {
    const query = departmentId
      ? `?departmentId=${encodeURIComponent(departmentId)}${includeSubDepartments ? '&includeSubDepartments=true' : ''}`
      : '';
    return this.httpService.get<IncomingDocumentModel[]>(
      this.baseUrl + "GetAll" + query
    );
  }

  // Birimin teslim alınmayı bekleyen evrakları: Birim Gelen Evrakları ekranındaki
  // "Teslim Alınmayı Bekleyenler" süzgeciyle aynı sayım (silinmemiş ve Teslim Edildi olmayan)
  getDepartmentDeliveryStats(departmentId: DepartmentId, includeSubDepartments = false) {
    return this.getAllIncomingDocuments(departmentId, includeSubDepartments).pipe(
      map(docs => {
        const list = (docs ?? []).filter(d => !d.isDeleted);
        return { pending: list.filter(d => d.status !== 3).length, total: list.length };
      })
    );
  }

  // GET BY QR CODE
  GetByQrCode(qrCode: string) {
    return this.httpService.get<IncomingDocumentModel>(
      `${this.baseUrl}GetByQrCode?qrCode=${encodeURIComponent(qrCode)}`
    );
  }

  // GET BY DOCUMENT ID
  getIncomingDocumentByDocumentId(documentId: string) {
    return this.httpService.get<IncomingDocumentModel>(
      `${this.baseUrl}GetById?id=${encodeURIComponent(documentId)}`
    );
  }

  // CREATE. showErrorToast = false: backend mesajını (ör. alıcı doğrulaması) ekran gösterir.
  createIncomingDocument(model: IncomingDocumentModel, showErrorToast = true) {
    return this.httpService.post<any>(
      `${this.baseUrl}Create`,
      model,
      showErrorToast ? undefined : skipErrorToast()
    );
  }

  // İLK KAYITTA YAYINLA: Create'e status 6 gönderir. Backend evrakı Kayıt (2) olarak açıp
  // kuyruğa alır; eksik bilgide evrak HİÇ kaydedilmez ve nedeni Message alanında döner.
  createAndPublishIncomingDocument(model: IncomingDocumentModel) {
    return this.httpService.post<any>(
      `${this.baseUrl}Create`,
      { ...model, status: INCOMING_STATUS_PUBLISH_REQUEST },
      skipErrorToast()
    );
  }

  createIncomingDocumentPreRegister(model: IncomingDocumentPreRegisterModel) {
    return this.httpService.post<PreRegisterResponse>(
      `${this.baseUrl}PreRegister`,
      model
    );
  }

  // UPDATE. recipients gönderilirse alıcı listesi onunla DEĞİŞTİRİLİR, gönderilmezse dokunulmaz.
  // departmentId recipients'sız gönderilmemeli: backend alıcı listesini o tek birime indirger.
  updateIncomingDocument(model: IncomingDocumentModel, showErrorToast = true) {
    return this.httpService.put<any>(
      `${this.baseUrl}Update`,
      model,
      showErrorToast ? undefined : skipErrorToast()
    );
  }

  // "Nereye" alıcıları: silinmemiş, eklenme sırasıyla, birim adıyla. GetById alıcıları döndürmez.
  getDistributions(incomingDocumentId: string, showErrorToast = true) {
    return this.httpService.get<IncomingDocumentDistributionModel[]>(
      `${this.baseUrl}GetDistributions?incomingDocumentId=${encodeURIComponent(incomingDocumentId)}`,
      showErrorToast ? undefined : skipErrorToast()
    );
  }

  // Detay popup'ları için GetById + alıcılar. GetById'de distributions boş geldiğinden liste
  // GetDistributions'tan eklenir; o çağrı başarısızsa distributions undefined kalır ve çağıran
  // taraf liste satırındaki alıcılara düşebilir.
  getIncomingDocumentWithDistributions(id: string) {
    return forkJoin({
      doc: this.getIncomingDocumentByDocumentId(id),
      distributions: this.getDistributions(id, false).pipe(catchError(() => of(undefined))),
    }).pipe(map(({ doc, distributions }) => doc && { ...doc, distributions }));
  }

  // YAYINLA: Update'e status 6 gönderir. Backend evrakı Atlas kuyruğuna almadan önce doğrular
  // (konu, evrak tarihi, gizlilik, gönderen kurum ve DETSİS kodu); eksik bilgide nedeni
  // Message alanında döner. Mesajı ekran gösterdiği için genel "Sunucu Hatası" toast'ı atlanır.
  publishIncomingDocument(model: IncomingDocumentModel) {
    return this.httpService.put<any>(
      `${this.baseUrl}Update`,
      { ...model, status: INCOMING_STATUS_PUBLISH_REQUEST },
      skipErrorToast()
    );
  }

  // BELGE YÜKLE: tarayıcı hattı dışında, henüz taranmamış ön kayıt evrakına
  // dosya yükler. Backend sözleşmesi (multipart/form-data):
  //   incomingDocumentId : Guid   (ön kayıtlı evrakın Id'si)
  //   file               : PDF    (en fazla 20 MB)
  //   userId             : string (yükleyen kullanıcı)
  uploadFile(incomingDocumentId: string, file: File, userId: string) {
    const formData = new FormData();
    formData.append('incomingDocumentId', incomingDocumentId);
    formData.append('userId', userId);
    formData.append('file', file, file.name);

    return this.httpService.post<any>(
      `${this.baseUrl}UploadFile`,
      formData
    );
  }

  // EVRAK NUMARASIYLA YÜKLE: numaraya ait gelen evrak varsa dosya ona bağlanır, yoksa
  // yeni gelen evrak oluşturulur. Evrak status 2 ve electronicCopy true olur; aktif
  // zimmeti yoksa userId'ye zimmetlenir. Yanıtta Id dönmez (GetByQrCode ile alınır).
  // Backend sözleşmesi (multipart/form-data):
  //   documentNumber : string (QR kodu)
  //   file           : PDF    (en fazla 20 MB)
  //   userId         : string (yükleyen kullanıcı)
  // Numaraya daha önce dosya bağlanmışsa 500 döner.
  uploadWithDocumentNumber(documentNumber: string, file: File, userId: string) {
    const formData = new FormData();
    formData.append('documentNumber', documentNumber);
    formData.append('file', file, file.name);
    formData.append('userId', userId);

    return this.httpService.post<{ message: string; data: unknown }>(
      `${this.baseUrl}UploadWithDocumentNumber`,
      formData
    );
  }

  // OCR Filtreli liste
  getIncomingDocumentsByStatus(status: string, departmentId?: DepartmentId | null) {
    const departmentQuery = departmentId ? `&departmentId=${encodeURIComponent(departmentId)}` : '';
    return this.httpService.createResource<IncomingDocumentModel[]>(
      `${this.baseUrl}GetAll?Status=${encodeURIComponent(status)}${departmentQuery}`
    );
  }
  // GET BY STATUS: DocumentStatusEnum değerine göre (1 Ön Kayıt, 2 Güncelleme, 3 Teslim,
  // 4 Eşleştirme, 5 Ocr, 6 Yayınla). departmentId ve createdUserId isteğe bağlı süzgeçlerdir.
  getIncomingDocumentsByStatusCode(status: number, options?: { departmentId?: DepartmentId | null; createdUserId?: string }) {
    const params = [`status=${status}`];
    if (options?.departmentId) params.push(`departmentId=${encodeURIComponent(options.departmentId)}`);
    if (options?.createdUserId) params.push(`createdUserId=${encodeURIComponent(options.createdUserId)}`);
    return this.httpService.get<IncomingDocumentModel[]>(
      `${this.baseUrl}GetByStatus?${params.join('&')}`
    );
  }
  getIncomingDocumentsByDirection(documentDirection: string) {
    return this.httpService.createResource<IncomingDocumentModel[]>(
      `${this.baseUrl}GetByDirection?documentDirection=${encodeURIComponent(documentDirection)}`
    );
  }
  /**
   * Hatalı ön kaydı siler (soft delete). Backend yalnızca Ön Kayıt durumundaki, yayına gönderilmemiş,
   * başkasının işleme almadığı evrakı; Yönetici her kaydı, diğerleri yalnızca kendi kaydını siler.
   * Hata nedeni backend'in Message alanından okunur (bkz. incomingErrorMessage).
   */
  deletePreRegistration(id: string) {
    return this.httpService.post<{ message?: string }>(`${this.baseUrl}DeletePreRegistration`, { id }, skipErrorToast());
  }

  /**
   * Yayına gönderilmemiş evrakı siler (yalnızca yönetici; ön kayıt ya da kayıt aşaması). Yayına
   * gönderilmiş ya da teslim edilmiş evrakı backend reddeder; neden Message alanından okunur.
   */
  deleteUnpublished(id: string) {
    return this.httpService.post<{ message?: string }>(`${this.baseUrl}DeleteUnpublished`, { id }, skipErrorToast());
  }

  /**
   * Yayına gönderilmemiş evrakı silmeden ön kayda döndürür (Yönetici, Gelen Evrak): kayıt bilgileri temizlenir,
   * bağlı tarama havuza döner, zimmet ön kaydı yapana geçer. Kural ihlalinde neden Message alanından okunur.
   */
  revertToPreRegistration(id: string) {
    return this.httpService.post<{ message?: string }>(`${this.baseUrl}RevertToPreRegistration`, { id }, skipErrorToast());
  }

  /** Evrakın dosyası blob olarak (önizleme penceresi için); hata ekranda gösterileceği için toast çıkmaz */
  getPdfFile(fileName: string) {
    return this.#http.get(`api/ScannedDocuments/GetPdf?fileName=${encodeURIComponent(fileName)}`,
      { responseType: 'blob', observe: 'response', context: new HttpContext().set(SKIP_ERROR_TOAST, true) });
  }

  getPendingCount(userId: string) {
    return this.httpService.get<number>(
      `${this.baseUrl}GetPendingCount?userId=${encodeURIComponent(userId)}`
    );
  }

  // Bugün gelen evraklar
  private todayStatsSignal = signal<IncomingDocumentTodayStats | null>(null);

  get todayStats() {
    return this.todayStatsSignal();
  }

  async loadTodayStats(): Promise<IncomingDocumentTodayStats | null> {
    try {
      const stats$ = this.httpService.get<IncomingDocumentTodayStats>(
        this.baseUrl + 'GetTodayStats'
      );
      const stats = await firstValueFrom(stats$);
      this.todayStatsSignal.set(stats);
      return stats;
    } catch (error) {
      console.error('Incoming document stats load error:', error);
      return null;
    }
  }

  private last30DaysStatsSignal = signal<IncomingDocumentLast30DaysStats | null>(null);

  get last30DaysStats() {
    return this.last30DaysStatsSignal();
  }

  async loadLast30DaysStats(): Promise<IncomingDocumentLast30DaysStats | null> {
    try {
      const stats$ = this.httpService.get<IncomingDocumentLast30DaysStats>(
        this.baseUrl + 'GetLast30DaysStats'
      );
      const stats = await firstValueFrom(stats$);
      this.last30DaysStatsSignal.set(stats);
      return stats;
    } catch (error) {
      console.error('Incoming document last 30 days stats load error:', error);
      return null;
    }
  }


  private pendingScanStatsSignal = signal<IncomingDocumentPendingScanStats | null>(null);

  get pendingScanStats() {
    return this.pendingScanStatsSignal();
  }

  async loadPendingScanStats(): Promise<IncomingDocumentPendingScanStats | null> {
    try {
      const stats$ = this.httpService.get<IncomingDocumentPendingScanStats>(
        this.baseUrl + 'GetPendingScanStats'
      );
      const stats = await firstValueFrom(stats$);
      this.pendingScanStatsSignal.set(stats);
      return stats;
    } catch (error) {
      console.error('Pending scan stats load error:', error);
      return null;
    }
  }

  private ocrQueueStatsSignal = signal<IncomingDocumentOcrQueueStats | null>(null);

  get ocrQueueStats() {
    return this.ocrQueueStatsSignal();
  }

  async loadOcrQueueStats(): Promise<IncomingDocumentOcrQueueStats | null> {
    try {
      const stats$ = this.httpService.get<IncomingDocumentOcrQueueStats>(
        this.baseUrl + 'GetOcrQueueStats'
      );
      const stats = await firstValueFrom(stats$);
      this.ocrQueueStatsSignal.set(stats);
      return stats;
    } catch (error) {
      console.error('OCR queue stats load error:', error);
      return null;
    }
  }

}

export interface PreRegisterResponse {
  id: string;
}
