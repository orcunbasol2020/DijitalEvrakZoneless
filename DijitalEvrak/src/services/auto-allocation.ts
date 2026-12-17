import { Injectable, inject } from '@angular/core';
import { HttpContext } from '@angular/common/http';
import { Observable, catchError, of } from 'rxjs';
import { HttpService } from './http';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { DepartmentId, idKey } from '../models/ids';
import { DepartmentModel } from './department';

const GENERAL_DIRECTORATE_LEVEL = 4;
const DEPUTY_GENERAL_DIRECTORATE_LEVEL = 5;
const MAX_DEPTH = 30;

/**
 * Birimin evrak sorumlusu kapsamının kökü: birimden yukarı ilk Genel Müdürlük (seviye 4); üstünde GM yoksa birimin
 * kendisi. Backend ManagementRecipients.FindManagementUnits / DepartmentService.GetScopeAsync ile aynı kural.
 */
export function scopeRootId(departmentId: DepartmentId, byId: ReadonlyMap<string, DepartmentModel>): DepartmentId {
  let current = byId.get(idKey(departmentId) ?? '');
  for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
    if (current.level === GENERAL_DIRECTORATE_LEVEL) return current.id;
    if (current.level != null && current.level < GENERAL_DIRECTORATE_LEVEL) break;
    current = current.parentId != null ? byId.get(idKey(current.parentId) ?? '') : undefined;
  }
  return departmentId;
}

/**
 * "Nereye"de Genel Müdürlük ya da Genel Müdür Yardımcılığı seçilince birim adının yanında gösterilen evrak sorumlusu:
 * birimin kapsam kökündeki (GM) otomatik zimmet kişisi (Birim Sorumluları ekranında yıldızlı; yayınlanan evrak ona
 * zimmetlenir). Diğer birimlerde, kişi seçilmemişse ya da artık geçerli değilse null.
 */
export function recipientOfficerName(
  departmentId: DepartmentId | null | undefined,
  byId: ReadonlyMap<string, DepartmentModel>,
  officerByRoot: ReadonlyMap<string, string>
): string | null {
  const dept = departmentId != null ? byId.get(idKey(departmentId) ?? '') : undefined;
  if (!dept || (dept.level !== GENERAL_DIRECTORATE_LEVEL && dept.level !== DEPUTY_GENERAL_DIRECTORATE_LEVEL)) return null;
  return officerByRoot.get(idKey(scopeRootId(dept.id, byId)) ?? '') ?? null;
}

/** Geçerli otomatik zimmet kişileri: kapsam kökü (GM) → ad soyad */
export function officersByRoot(officers: readonly AutoAllocationOfficerModel[]): Map<string, string> {
  return new Map(officers.filter(o => o.isValid).map(o => [idKey(o.departmentId) ?? '', o.userFullName]));
}

/** Genel müdürlüğün otomatik zimmet kişisi (yayınlanan evrak bu sorumluya zimmetlenir) */
export interface AutoAllocationOfficerModel {
  /** Kapsam kökü: genel müdürlük (GM'siz birimlerde birimin kendisi) */
  departmentId: DepartmentId;
  userId: string;
  userFullName: string;
  /** false: kişi artık bu GM'nin aktif Birim Evrak Sorumlusu değil; backend yedek kurala düşer (birimi GM'ye en yakın sorumlu, eşitlikte en az zimmetli) */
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

  /** Otomatik zimmet kişileri; uç yoksa ya da yetki yoksa boş liste (Nereye'deki sorumlu adı gösterilmez) */
  getOfficers(): Observable<AutoAllocationOfficerModel[]> {
    return this.#http.get<AutoAllocationOfficerModel[]>(this.listUrl, { context: quiet() }).pipe(catchError(() => of([])));
  }

  set(departmentId: DepartmentId, userId: string) {
    return this.#http.post<{ message?: string }>(`${this.#baseUrl}Set`, { departmentId, userId }, { context: quiet() });
  }

  clear(departmentId: DepartmentId) {
    return this.#http.post<{ message?: string }>(`${this.#baseUrl}Clear`, { departmentId }, { context: quiet() });
  }
}
