import { Injectable, inject } from '@angular/core';
import { HttpContext } from '@angular/common/http';
import { Observable, catchError, of } from 'rxjs';
import { HttpService } from './http';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { DepartmentId, idKey, sameId } from '../models/ids';
import { DepartmentModel } from './department';

const GENERAL_DIRECTORATE_LEVEL = 4;
const DEPUTY_GENERAL_DIRECTORATE_LEVEL = 5;
const MAX_DEPTH = 30;

/** gm: kök birimden yukarı ilk Genel Müdürlük; top: GM'siz, makam birimine doğrudan bağlı üst birim (ör. BÖZK); self: ikisi de yok */
export type ScopeRootKind = 'gm' | 'top' | 'self';

const officeKeysCache = new WeakMap<ReadonlyMap<string, DepartmentModel>, Set<string>>();

/**
 * Makam birimleri (Bakan, Bakan Yardımcılıkları): en az bir Genel Müdürlüğün üst zincirinde olan, kendisi GM olmayan
 * birimler; ada göre değil ağaçtan bulunur. Aynı harita için bir kez hesaplanır.
 */
function managementOfficeKeys(byId: ReadonlyMap<string, DepartmentModel>): Set<string> {
  let keys = officeKeysCache.get(byId);
  if (keys) return keys;
  keys = new Set<string>();
  for (const gm of byId.values()) {
    if (gm.level !== GENERAL_DIRECTORATE_LEVEL) continue;
    let current = gm.parentId != null ? byId.get(idKey(gm.parentId) ?? '') : undefined;
    for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
      const key = idKey(current.id) ?? '';
      if (current.level === GENERAL_DIRECTORATE_LEVEL || keys.has(key)) break;
      keys.add(key);
      current = current.parentId != null ? byId.get(idKey(current.parentId) ?? '') : undefined;
    }
  }
  officeKeysCache.set(byId, keys);
  return keys;
}

/**
 * Birimin evrak sorumlusu kapsamının kökü: birimden yukarı ilk Genel Müdürlük (seviye 4); GM yoksa makam birimine
 * (Bakan, Bakan Yardımcılığı) doğrudan bağlı ata (BÖZK, Teftiş Kurulu, Diplomasi Akademisi ...); o da yoksa birimin
 * kendisi. Backend DepartmentScopeRoot.Find / DepartmentService.GetScopeAsync ile aynı kural.
 */
export function scopeRoot(
  departmentId: DepartmentId,
  byId: ReadonlyMap<string, DepartmentModel>
): { id: DepartmentId; kind: ScopeRootKind } {
  const parentOf = (d: DepartmentModel) => d.parentId != null ? byId.get(idKey(d.parentId) ?? '') : undefined;

  let current = byId.get(idKey(departmentId) ?? '');
  for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
    if (current.level === GENERAL_DIRECTORATE_LEVEL) return { id: current.id, kind: 'gm' };
    if (current.level != null && current.level < GENERAL_DIRECTORATE_LEVEL) break;
    current = parentOf(current);
  }

  const offices = managementOfficeKeys(byId);
  if (offices.has(idKey(departmentId) ?? '')) return { id: departmentId, kind: 'self' };
  current = byId.get(idKey(departmentId) ?? '');
  for (let depth = 0; current && depth < MAX_DEPTH; depth++) {
    if (current.parentId != null && offices.has(idKey(current.parentId) ?? '')) return { id: current.id, kind: 'top' };
    current = parentOf(current);
  }
  return { id: departmentId, kind: 'self' };
}

export function scopeRootId(departmentId: DepartmentId, byId: ReadonlyMap<string, DepartmentModel>): DepartmentId {
  return scopeRoot(departmentId, byId).id;
}

/**
 * "Nereye"de Genel Müdürlük, Genel Müdür Yardımcılığı ya da GM'siz üst birim (ör. BÖZK) seçilince birim adının
 * yanında gösterilen evrak sorumlusu: birimin kapsam kökündeki otomatik zimmet kişisi (Birim Sorumluları ekranında
 * yıldızlı; yayınlanan evrak ona zimmetlenir). Diğer birimlerde, kişi seçilmemişse ya da artık geçerli değilse null.
 */
export function recipientOfficerName(
  departmentId: DepartmentId | null | undefined,
  byId: ReadonlyMap<string, DepartmentModel>,
  officerByRoot: ReadonlyMap<string, string>
): string | null {
  const dept = departmentId != null ? byId.get(idKey(departmentId) ?? '') : undefined;
  if (!dept) return null;
  const root = scopeRoot(dept.id, byId);
  const shown = dept.level === GENERAL_DIRECTORATE_LEVEL || dept.level === DEPUTY_GENERAL_DIRECTORATE_LEVEL
    || (root.kind === 'top' && sameId(root.id, dept.id));
  return shown ? officerByRoot.get(idKey(root.id) ?? '') ?? null : null;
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
