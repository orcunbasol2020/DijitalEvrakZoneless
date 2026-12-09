import { Injectable, inject } from '@angular/core';
import { HttpContext } from '@angular/common/http';
import { Observable, catchError, map, of, shareReplay } from 'rxjs';
import { HttpService } from './http';
import { Common } from './common';
import { RoleService } from './role-service';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { DepartmentId } from '../models/ids';

/** GET api/Users/GetMyDepartmentScope: oturumdaki kullanıcının genel müdürlük kapsamı */
export interface DepartmentScope {
  rootDepartmentId: DepartmentId;
  rootDepartmentName: string;
  rootDepartmentShortName: string | null;
  /** false: üstünde genel müdürlük yok (misyon vb.), kök kullanıcının kendi birimi */
  isGeneralDirectorate: boolean;
  /** Kök dahil kapsamdaki tüm birimler */
  departmentIds: DepartmentId[];
}

/** Birim ekranlarının evrak / kullanıcı sorgusuna eklediği süzgeç */
export interface UnitFilter {
  departmentId: DepartmentId;
  /** true: departmentId'nin alt birimleri de (backend'de includeSubDepartments) */
  includeSubDepartments: boolean;
}

/**
 * Birim Evrak Sorumlusu ve Birim Yöneticisi genel müdürlüğün tamamını görür (kök + alt birimler; backend
 * kapsam dışı istekleri 403 ile reddeder). Diğer kullanıcılar ve uç yokken (canlıya çıkmadan, 404)
 * eski davranış: yalnızca kendi birimi. Uç yoksa süzgeç hiçbir zaman boş kalmaz; aksi halde backend
 * eski sürümde süzgeçsiz isteğe tüm evrakları döndürürdü.
 * Bkz. backend degisiklik_notlari/birim_sorumlusu_genel_mudurluk_kapsami.md
 */
@Injectable({ providedIn: 'root' })
export class DepartmentScopeService {
  readonly #http = inject(HttpService);
  readonly #common = inject(Common);
  readonly #roles = inject(RoleService);

  /** Kullanıcı başına tek istek; başka kullanıcıyla girilince yeniden alınır */
  #cache?: { userId: string; scope$: Observable<DepartmentScope | null> };

  /** Kapsamla çalışan kullanıcı: birim rolü var, Yönetici / Gelen Evrak değil (backend kuralıyla aynı) */
  get usesScope(): boolean {
    return this.#roles.hasBirimEvrakRole() && !this.#roles.hasAny(['Yönetici', 'Gelen Evrak']);
  }

  /** Kapsam; uç yoksa ya da kullanıcının birimi bulunamazsa null */
  scope$(): Observable<DepartmentScope | null> {
    const userId = this.#common.user()?.id ?? '';
    if (!this.#cache || this.#cache.userId !== userId) {
      const scope$ = this.#http.get<DepartmentScope>('api/Users/GetMyDepartmentScope',
        { context: new HttpContext().set(SKIP_ERROR_TOAST, true) }).pipe(
          catchError(() => of(null)),
          shareReplay(1));
      this.#cache = { userId, scope$ };
    }
    return this.#cache.scope$;
  }

  /** Kullanıcının birim süzgeci; birimi olmayan kullanıcıda null (istek atılmamalı) */
  unitFilter$(): Observable<UnitFilter | null> {
    const own = this.#common.user()?.departmentId ?? null;
    const ownFilter: UnitFilter | null = own ? { departmentId: own, includeSubDepartments: false } : null;
    if (!this.usesScope) return of(ownFilter);
    return this.scope$().pipe(map(s => s
      ? { departmentId: s.rootDepartmentId, includeSubDepartments: true }
      : ownFilter));
  }

  /** Birim bu kullanıcının kapsamında mı (zarf / teslim ekranlarındaki "evrak benim birimimde mi") */
  inScope$(departmentId: DepartmentId | null | undefined): Observable<boolean> {
    const own = this.#common.user()?.departmentId ?? null;
    if (departmentId == null) return of(false);
    if (!this.usesScope) return of(departmentId === own);
    return this.scope$().pipe(map(s => s ? s.departmentIds.includes(departmentId) : departmentId === own));
  }
}
