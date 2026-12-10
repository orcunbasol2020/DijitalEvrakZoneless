import { Injectable, inject } from '@angular/core';
import { HttpContext } from '@angular/common/http';
import { HttpService } from './http';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { DepartmentId } from '../models/ids';

/** Genel müdürlüğün otomatik zimmet kişisi (yayınlanan evrak bu sorumluya zimmetlenir) */
export interface AutoAllocationOfficerModel {
  /** Kapsam kökü: genel müdürlük (GM'siz birimlerde birimin kendisi) */
  departmentId: DepartmentId;
  userId: string;
  userFullName: string;
  /** false: kişi artık bu GM'nin aktif Birim Evrak Sorumlusu değil; backend yedek kurala (en az zimmetli) düşer */
  isValid: boolean;
}

/** Genel müdürlük kapsama durumu (GetCoverage): otomatik zimmetin gidebileceği sorumlu var mı */
export interface AutoAllocationCoverageModel {
  departmentId: DepartmentId;
  departmentName: string;
  departmentShortName: string | null;
  /** GM kapsamındaki aktif Birim Evrak Sorumlusu sayısı; 0 ise otomatik zimmet yapılamaz */
  officerCount: number;
  autoOfficerUserId: string | null;
  autoOfficerFullName: string | null;
  autoOfficerValid: boolean | null;
}

const quiet = () => new HttpContext().set(SKIP_ERROR_TOAST, true);

/**
 * Yayında otomatik zimmet: GM başına önceden seçilen Birim Evrak Sorumlusu (Yönetici, Gelen Evrak).
 * Özellik Uygulama Ayarları'ndaki AutoAllocateOnPublish ile açılıp kapanır.
 * Bkz. backend degisiklik_notlari/yayinda_otomatik_zimmet.md
 */
@Injectable({ providedIn: 'root' })
export class AutoAllocationService {
  readonly #http = inject(HttpService);
  readonly #baseUrl = 'api/AutoAllocationOfficers/';

  readonly listUrl = `${this.#baseUrl}GetAll`;
  readonly coverageUrl = `${this.#baseUrl}GetCoverage`;

  set(departmentId: DepartmentId, userId: string) {
    return this.#http.post<{ message?: string }>(`${this.#baseUrl}Set`, { departmentId, userId }, { context: quiet() });
  }

  clear(departmentId: DepartmentId) {
    return this.#http.post<{ message?: string }>(`${this.#baseUrl}Clear`, { departmentId }, { context: quiet() });
  }
}
