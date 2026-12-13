import { inject, Injectable } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { ScanPoolImportInstance } from '../models/scan-pool-import-status.model';

/** Bir aktarım turu (ComSyncRuns). Zamanlar UTC ("Z" ekli). */
export interface ComSyncRun {
  id: string;
  instanceName: string;
  startedAtUtc: string;
  /** Boşsa tur sürüyor ya da pod tur ortasında kapandı */
  finishedAtUtc: string | null;
  succeeded: boolean;
  /** Tablo başına özet, ör. "ComAgency: 175231 satır, 3 yeni, 12 değişen, 0 kaldırılan." */
  message: string | null;
  error: string | null;
}

/** GET api/ComSync/GetStatus */
export interface ComSyncStatus {
  /** Planlı (gecelik) aktarım açık mı; kapalıyken de elle aktarılabilir */
  enabled: boolean;
  /** Planlı saat "HH:mm" (timeZone'a göre) */
  runAt: string;
  timeZone: string;
  serverTimeUtc: string;
  nextScheduledRunUtc: string;
  /** İsteği alan pod'da henüz başlamamış elle tur var mı */
  manualRunPending: boolean;
  /** Pod durumları; tarama servisinin durum kartıyla aynı yapı */
  instances: ScanPoolImportInstance[];
  /** Son turlar, yeniden eskiye */
  runs: ComSyncRun[];
}

/**
 * HITIT Com tablolarının (kurum, birim, kullanıcı) aktarımı. Yalnızca yönetici.
 * Hatalar ekranda gösterildiği için genel hata toast'ı atlanır.
 */
@Injectable({ providedIn: 'root' })
export class ComSyncService {
  readonly #http = inject(HttpClient);
  readonly #baseUrl = 'api/ComSync/';
  readonly #quiet = () => ({ context: new HttpContext().set(SKIP_ERROR_TOAST, true) });

  getStatus() {
    return this.#http.get<ComSyncStatus>(`${this.#baseUrl}GetStatus`, this.#quiet());
  }

  /** Turu arka planda başlatır; sonuç getStatus'taki son turlarda görünür. Sürüyorsa / sıradaysa 409. */
  run() {
    return this.#http.post<{ message: string }>(`${this.#baseUrl}Run`, null, this.#quiet());
  }
}
