import { Injectable, inject } from '@angular/core';
import { FlexiToastService } from 'flexi-toast';
import { catchError, firstValueFrom, of, throwError } from 'rxjs';
import { UPLOAD_DOCUMENT_ROLES } from '../../components/upload-document-modal/upload-document-modal';
import { IncomingDocumentModel } from '../models/incoming-document/incoming-document.model';
import { IncomingDocumentPreRegisterModel } from '../models/incoming-document/incomingdocument-pregister.model';
import { ScanFileModel } from '../models/scanneddocument.model';
import { Common } from './common';
import { INCOMING_STATUS_ON_KAYIT, IncomingDocumentService } from './incomingdocument';
import { RoleService } from './role-service';
import { ScannedDocumentService, scanPoolErrorMessage } from './scanneddocument';

/** Arama sürerken ekranda gösterilen adım */
export type QrLookupStep = 'search' | 'transfer';

export type QrLookupResult =
  /**
   * Evrak Kayıt'ta açılabilir; noFile: dosyasız evrak (Evrak Türü Yazı, Belge Tarihi bugün varsayılanları uygulanır);
   * registered: evrak ön kayıt aşamasını geçmiş (kaydı yapılmış)
   */
  | { kind: 'open'; noFile: boolean; registered?: boolean }
  /** Numaranın havuzda birden fazla taraması var; hangisinin bağlanacağını kullanıcı seçer (Taranandan Çek) */
  | { kind: 'choose-scan' }
  /** Ön kaydı yok ve kullanıcının ön kayıt açma yetkisi yok */
  | { kind: 'not-found' }
  /** Ön kayıtta, dosyası yok ve kullanıcının belgesiz kayıt yetkisi yok */
  | { kind: 'not-scanned' }
  /** Ön kayıt açılamadı (yeniden denenebilir); neden gösterildi */
  | { kind: 'create-failed' }
  /** Sorgu ya da taranmış belge aktarımı başarısız; neden gösterildi */
  | { kind: 'failed' };

/**
 * Okutulan evrak numarasının Evrak Kayıt'ta açılabilir hâle getirilmesi (QR Okut ve Evrak Kayıt > Sıradaki evrak
 * aynı kuralları kullanır). Numaranın geçerli biçimde olduğu çağıranda denetlenir.
 *
 * - Evrakın dosyası yoksa (ya da evrak hiç yoksa) önce taranan belge havuzuna bakılır: tek tarama onay sorulmadan
 *   evraka bağlanır, birden fazlaysa kullanıcı seçer. Havuz araması evrak sorgusuyla aynı anda başlar.
 * - Havuzda da belge yoksa: evrak hiç yoksa evrak kayıt yetkilisi için ön kayıt kendiliğinden açılır (zimmet
 *   kendisine); ön kayıttaki dosyasız evrakla yalnızca yetkili kayda geçer; ön kayıt dışındaki evrak herkese açılır.
 */
@Injectable({ providedIn: 'root' })
export class QrDocumentLookup {
  readonly #incomingDocuments = inject(IncomingDocumentService);
  readonly #scannedDocuments = inject(ScannedDocumentService);
  readonly #roles = inject(RoleService);
  readonly #common = inject(Common);
  readonly #toast = inject(FlexiToastService);

  /** Dosyasız evrakla kayda geçmek ve ön kaydı olmayan numarayla ön kayıt açmak (bkz. UPLOAD_DOCUMENT_ROLES) */
  canRegister(): boolean {
    return this.#roles.hasAny(UPLOAD_DOCUMENT_ROLES);
  }

  async resolve(code: string, onStep?: (step: QrLookupStep) => void): Promise<QrLookupResult> {
    const poolSearch = this.#searchScanPool(code);

    let doc: IncomingDocumentModel | null;
    try {
      doc = await firstValueFrom(this.#incomingDocuments.GetByQrCode(code).pipe(
        // Numaraya ait evrak yoksa (404) taranan belge havuzuna yine bakılır
        catchError(err => err?.status === 404 ? of(null) : throwError(() => err))
      ));
    } catch {
      this.#toast.showToast('Hata', 'Evrak sorgulanamadı.', 'error');
      return { kind: 'failed' };
    }

    if (!doc?.documentName) {
      const files = await poolSearch;
      if (files.length > 1) return { kind: 'choose-scan' };
      if (files.length === 1) {
        // Havuzda belge varken aktarım yapılamadıysa belgesiz kayda geçilmez; numara yeniden okutulabilir
        onStep?.('transfer');
        return await this.#transferFromScanPool(files[0], code) ? { kind: 'open', noFile: false } : { kind: 'failed' };
      }
    }

    if (!doc) {
      if (!this.canRegister()) return { kind: 'not-found' };
      // Ön kayıt arka planda açılır; ayrı bir adım ya da bildirim gösterilmez
      return await this.preRegister(code) ? { kind: 'open', noFile: true } : { kind: 'create-failed' };
    }

    // Ön kayıt dışındaki evrak dosyası olsun olmasın doğrudan açılır
    if (doc.status !== INCOMING_STATUS_ON_KAYIT) return { kind: 'open', noFile: false, registered: true };
    if (doc.documentName) return { kind: 'open', noFile: false };

    return this.canRegister() ? { kind: 'open', noFile: true } : { kind: 'not-scanned' };
  }

  /** Numarayla ön kayıt (Ön Kayıt ekranındaki gibi, zimmet açan kullanıcıya); yalnızca hata bildirilir */
  async preRegister(code: string): Promise<boolean> {
    const userId = this.#common.user()?.id;
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return false;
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

    try {
      await firstValueFrom(this.#incomingDocuments.createIncomingDocumentPreRegister(model));
      return true;
    } catch {
      this.#toast.showToast('Hata', 'Evrak ön kaydı oluşturulamadı.', 'error');
      return false;
    }
  }

  async #searchScanPool(code: string): Promise<ScanFileModel[]> {
    try {
      return await firstValueFrom(this.#scannedDocuments.searchScanPool(code)) ?? [];
    } catch (err) {
      // Tarama servisine ulaşılamazsa taranmamış / bulunamadı akışıyla devam edilir
      console.error('Taranan belge havuzu aranamadı:', err);
      return [];
    }
  }

  async #transferFromScanPool(file: ScanFileModel, code: string): Promise<boolean> {
    const userId = this.#common.user()?.id;
    if (!userId) {
      this.#toast.showToast('Hata', 'Kullanıcı bulunamadı', 'error');
      return false;
    }

    try {
      // Belge havuzdan alınıp evrak takibe kopyalanır; numarada evrak yoksa backend yeni gelen evrak açar
      await firstValueFrom(this.#scannedDocuments.transferScannedDocument(file.source, file.fileName, code, userId));
      return true;
    } catch (err) {
      console.error(err);
      this.#toast.showToast('Taranmış belge bağlanamadı', scanPoolErrorMessage(err), 'error');
      return false;
    }
  }
}
