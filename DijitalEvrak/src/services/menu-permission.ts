import { inject, Injectable, signal } from '@angular/core';
import { HttpClient, HttpContext } from '@angular/common/http';
import { SKIP_ERROR_TOAST } from '../interceptors/error-interceptor';
import { NavigationModel } from '../navigation';
import { normalizeRoleName } from './role-service';

/** GET api/MenuPermissions/GetAll satırı: yalnızca koddaki varsayılandan farklı hücreler */
export interface MenuPermissionModel {
  menuUrl: string;
  roleId: string;
  roleName: string;
  isAllowed: boolean;
}

/** POST api/MenuPermissions/Save öğesi */
export interface MenuPermissionSaveItem {
  menuUrl: string;
  roleId: string;
  isAllowed: boolean;
}

/** Menü adresi → rol adı → görür mü (yalnızca varsayılandan farklı hücreler) */
export type MenuPermissionMap = Record<string, Record<string, boolean>>;

/**
 * Menü Yetkileri ekranında değiştirilemeyen adresler: ana sayfa her kullanıcıya açık,
 * Menü Yetkileri sayfası her zaman yalnızca Yönetici'ye (yönetici kendini dışarıda bırakamasın).
 * Backend de Save'de bu adresleri reddeder.
 */
const FIXED_URLS = new Set(['/', '/menu-yetkileri']);

/** Menü Yetkileri ekranında satır olarak çıkan madde mi (kategori, gizli ve sabit maddeler hariç) */
export function isEditableMenuItem(nav: NavigationModel): boolean {
  return !nav.category && !!nav.url && !!nav.title && nav.visible !== false && !FIXED_URLS.has(nav.url);
}

/** Koddaki (navigation.ts) tanıma göre bu rolü taşıyan kullanıcı maddeyi görür mü */
export function seesByDefault(nav: NavigationModel, role: string): boolean {
  return (!nav.roles?.length || nav.roles.includes(role)) && !nav.excludeRoles?.includes(role);
}

const quiet = () => ({ context: new HttpContext().set(SKIP_ERROR_TOAST, true) });

/**
 * Yöneticinin Menü Yetkileri ekranında değiştirdiği menü / sayfa yetkileri (MenuPermissions tablosu).
 * Yalnızca koddaki tanımdan farklı hücreler saklanır; kaydı olmayan madde navigation.ts / app.routes.ts'deki
 * gibi davranır. Sol menü (RoleService.getMenu) ve rota koruması (roleGuard) aynı kaydı okur.
 */
@Injectable({ providedIn: 'root' })
export class MenuPermissionService {
  readonly #http = inject(HttpClient);
  readonly #baseUrl = 'api/MenuPermissions/';

  readonly permissions = signal<MenuPermissionMap>({});
  /** Kayıtlar okunabildi mi; okunamadıysa (oturum yok, backend güncel değil) ekran kaydetmeye izin vermez */
  readonly available = signal(false);

  #loading?: Promise<void>;

  /**
   * Kayıtları bir kez okur; sonraki çağrılar aynı sonucu bekler. Okunamazsa koddaki yetkiler
   * geçerli kalır ve bir sonraki çağrıda yeniden denenir (ör. giriş öncesi 401).
   */
  load(force = false): Promise<void> {
    if (!this.#loading || force) {
      this.#loading = new Promise<void>(resolve => {
        this.#http.get<MenuPermissionModel[]>(`${this.#baseUrl}GetAll`, quiet()).subscribe({
          next: list => {
            const map: MenuPermissionMap = {};
            for (const p of list ?? []) {
              if (FIXED_URLS.has(p.menuUrl)) continue;
              (map[p.menuUrl] ??= {})[normalizeRoleName(p.roleName)] = p.isAllowed;
            }
            this.permissions.set(map);
            this.available.set(true);
            resolve();
          },
          error: () => {
            this.#loading = undefined;
            resolve();
          }
        });
      });
    }
    return this.#loading;
  }

  /**
   * Bu adres için kayıt varsa kullanıcının görüp göremeyeceği; yoksa undefined (koddaki tanım geçerli).
   * Kayıt varken her rol için önce kendi hücresine, hücresi yoksa koddaki varsayılana bakılır;
   * rollerinden biri görüyorsa kullanıcı görür.
   */
  decide(url: string, userRoles: string[], defaultFor: (role: string) => boolean): boolean | undefined {
    if (FIXED_URLS.has(url)) return undefined;
    const cells = this.permissions()[url];
    if (!cells) return undefined;
    return userRoles.some(role => cells[role] ?? defaultFor(role));
  }

  save(items: MenuPermissionSaveItem[], userId: string) {
    return this.#http.post<{ message: string }>(`${this.#baseUrl}Save`, { userId, items }, quiet());
  }
}
