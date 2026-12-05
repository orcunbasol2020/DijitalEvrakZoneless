import { ChangeDetectionStrategy, Component, computed, inject, signal, ViewEncapsulation } from '@angular/core';
import { httpResource } from '@angular/common/http';
import { FlexiToastService } from 'flexi-toast';
import GenericModel from '../../../components/generic-model/generic-model';
import { navigations, NavigationModel } from '../../navigation';
import { RoleModel } from '../users/role/role';
import { isRoleVisible, normalizeRoleName, roleIcon } from '../../services/role-service';
import {
  isEditableMenuItem,
  MenuPermissionMap,
  MenuPermissionSaveItem,
  MenuPermissionService,
  seesByDefault
} from '../../services/menu-permission';
import { Common } from '../../services/common';
import { incomingErrorMessage } from '../../services/incomingdocument';

interface MenuRow {
  nav: NavigationModel;
  url: string;
  title: string;
  icon: string;
}

interface MenuGroup {
  category: string;
  label: string;
  icon: string;
  rows: MenuRow[];
}

/** Rol listesindeki sıra: menüde ağırlığı olan roller önce, diğerleri ada göre */
const ROLE_ORDER = ['Yönetici', 'Gelen Evrak', 'Giden Evrak', 'Ön Kayıt', 'Birim Yöneticisi', 'Birim Evrak Sorumlusu'];

/** Kategori başlıklarının simgeleri */
const CATEGORY_ICONS: Record<string, string> = {
  'Gelen Evrak': 'move_to_inbox',
  'Giden Evrak': 'outbox',
  'Zimmet': 'assignment_ind',
  'Kullanıcılar': 'diversity_3',
  'Parametreler': 'tune',
  'Ayarlar & Loglar': 'settings',
  'Raporlar': 'monitoring',
};

function sameRoles(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every(r => b.includes(r));
}

/**
 * Menü Yetkileri: hangi rolün hangi menüyü gördüğü (ve sayfasını açabildiği). Solda rol seçilir, sağda o rolün
 * menüleri kategorilere göre açılıp kapatılır. Kaydedilince yalnızca koddaki tanımdan farklı hücreler
 * MenuPermissions tablosuna yazılır; sol menü ve rota koruması aynı kaydı okur.
 * Ana sayfa, gizli menüler ve bu sayfa listede yoktur.
 */
@Component({
  imports: [GenericModel],
  templateUrl: './menu-yetkileri.html',
  styleUrl: './menu-yetkileri.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class MenuYetkileri {
  readonly #menuPermission = inject(MenuPermissionService);
  readonly #toast = inject(FlexiToastService);
  readonly #common = inject(Common);

  readonly roleIcon = roleIcon;

  readonly #rolesResult = httpResource<RoleModel[]>(() => 'api/Roles/GetAll');
  readonly rolesLoading = computed(() => this.#rolesResult.isLoading());
  readonly rolesFailed = computed(() => !!this.#rolesResult.error());

  /** Rol adı (uygulama içi yazım) → rol kimliği; kayıt kimlikle gönderilir */
  readonly #roleIds = computed(() => {
    const ids = new Map<string, string>();
    for (const r of this.#rolesResult.value() ?? []) {
      if (!r.isDeleted && r.id) ids.set(normalizeRoleName(r.name), r.id);
    }
    return ids;
  });

  /** Kullanımda olan (gizli olmayan) roller, uygulama içi yazımla */
  readonly roles = computed<string[]>(() => {
    const names = [...this.#roleIds().keys()].filter(isRoleVisible);
    return names.sort((a, b) => {
      const ia = ROLE_ORDER.indexOf(a), ib = ROLE_ORDER.indexOf(b);
      if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return a.localeCompare(b, 'tr');
    });
  });

  /** Menüler: sol menüdeki sırayla, kategorilere göre */
  readonly groups: MenuGroup[] = (() => {
    const groups: MenuGroup[] = [];
    let category = '';
    for (const nav of navigations) {
      if (nav.category) { category = nav.category; continue; }
      if (!isEditableMenuItem(nav)) continue;
      let group = groups.find(g => g.category === category);
      if (!group) {
        group = { category, label: category || 'Genel', icon: CATEGORY_ICONS[category] ?? 'folder', rows: [] };
        groups.push(group);
      }
      group.rows.push({ nav, url: nav.url!, title: nav.title!, icon: nav.icon ?? 'circle' });
    }
    return groups;
  })();

  readonly #rows = this.groups.flatMap(g => g.rows);
  readonly totalMenus = this.#rows.length;

  /** Kayıtlar okunamadıysa (backend güncel değil, bağlantı yok) kaydetme kapalı */
  readonly available = this.#menuPermission.available;
  readonly loaded = signal(false);
  readonly saving = signal(false);
  readonly saveError = signal<string | null>(null);

  readonly #selectedRole = signal<string | null>(null);
  /** Seçili rol; seçim yapılmadıysa listedeki ilk rol */
  readonly selectedRole = computed(() => {
    const selected = this.#selectedRole();
    const roles = this.roles();
    return selected && roles.includes(selected) ? selected : roles[0] ?? null;
  });

  readonly search = signal('');

  /** Arama uygulanmış gruplar; eşleşmeyen grup gizlenir */
  readonly visibleGroups = computed<MenuGroup[]>(() => {
    const q = this.search().trim().toLocaleLowerCase('tr');
    if (!q) return this.groups;
    return this.groups
      .map(g => ({ ...g, rows: g.rows.filter(r => r.title.toLocaleLowerCase('tr').includes(q)) }))
      .filter(g => g.rows.length);
  });

  /** Kaydedilmemiş değişiklikler: adres → o menüyü gören rollerin tamamı */
  readonly #edits = signal<Record<string, string[]>>({});

  constructor() {
    // Başka bir yönetici değiştirmiş olabilir: ekran açılırken kayıt yeniden okunur
    this.#menuPermission.load(true).then(() => this.loaded.set(true));
  }

  selectRole(role: string): void {
    this.#selectedRole.set(role);
  }

  // ---- Açılır kategoriler: başta ilki açık; arama varken hepsi açık ----

  readonly #openGroups = signal<Set<string>>(new Set(this.groups.slice(0, 1).map(g => g.category)));

  isOpen(group: MenuGroup): boolean {
    return !!this.search().trim() || this.#openGroups().has(group.category);
  }

  toggleOpen(group: MenuGroup): void {
    this.#openGroups.update(open => {
      const next = new Set(open);
      next.has(group.category) ? next.delete(group.category) : next.add(group.category);
      return next;
    });
  }

  readonly allOpen = computed(() => this.groups.every(g => this.#openGroups().has(g.category)));

  toggleAllOpen(): void {
    this.#openGroups.set(this.allOpen() ? new Set() : new Set(this.groups.map(g => g.category)));
  }

  /** Kategoride bu rol için kaydedilmemiş değişiklik var mı (kapalıyken başlıkta işaret) */
  groupDirty(group: MenuGroup, role: string): boolean {
    return group.rows.some(r => this.isDirty(r, role));
  }

  // ---- Durum ----

  /** Kayıtlı durum: kaydı olan rolde kayıt, olmayanda koddaki varsayılan */
  #savedRoles(row: MenuRow): string[] {
    const cells = this.#menuPermission.permissions()[row.url] ?? {};
    return this.roles().filter(r => cells[r] ?? seesByDefault(row.nav, r));
  }

  #currentRoles(row: MenuRow): string[] {
    return this.#edits()[row.url] ?? this.#savedRoles(row);
  }

  isOn(row: MenuRow, role: string): boolean {
    return this.#currentRoles(row).includes(role);
  }

  /** Koddaki varsayılandan farklı mı (kaydedilmiş ya da düzenleniyor) */
  isChanged(row: MenuRow, role: string): boolean {
    return this.isOn(row, role) !== seesByDefault(row.nav, role);
  }

  /** Kaydedilmemiş değişiklik mi */
  isDirty(row: MenuRow, role: string): boolean {
    const edited = this.#edits()[row.url];
    return !!edited && edited.includes(role) !== this.#savedRoles(row).includes(role);
  }

  #dirtyRows = computed(() => this.#rows.filter(r => {
    const edited = this.#edits()[r.url];
    return !!edited && !sameRoles(edited, this.#savedRoles(r));
  }));

  /** Kaydedilmemiş hücre sayısı (rol × menü) */
  readonly dirtyCount = computed(() =>
    this.#dirtyRows().reduce((n, r) => n + this.roles().filter(role => this.isDirty(r, role)).length, 0));

  roleOnCount(role: string): number {
    return this.#rows.filter(r => this.isOn(r, role)).length;
  }

  roleDirtyCount(role: string): number {
    return this.#rows.filter(r => this.isDirty(r, role)).length;
  }

  roleChangedCount(role: string): number {
    return this.#rows.filter(r => this.isChanged(r, role)).length;
  }

  groupOnCount(group: MenuGroup, role: string): number {
    return group.rows.filter(r => this.isOn(r, role)).length;
  }

  // ---- Değiştirme ----

  #set(row: MenuRow, role: string, on: boolean): void {
    const current = this.#currentRoles(row);
    if (current.includes(role) === on) return;
    const next = on ? [...current, role] : current.filter(r => r !== role);
    this.#edits.update(e => ({ ...e, [row.url]: next }));
    this.saveError.set(null);
  }

  toggle(row: MenuRow, role: string): void {
    if (this.saving()) return;
    this.#set(row, role, !this.isOn(row, role));
  }

  /** Kategorideki tüm menüleri bu rol için aç / kapat (hepsi açıksa kapatır) */
  toggleGroup(group: MenuGroup, role: string): void {
    if (this.saving()) return;
    const on = this.groupOnCount(group, role) < group.rows.length;
    for (const row of group.rows) this.#set(row, role, on);
  }

  resetCell(row: MenuRow, role: string): void {
    this.#set(row, role, seesByDefault(row.nav, role));
  }

  /** Seçili rolün tüm menülerini varsayılana döndür (kaydetmeden uygulanmaz) */
  resetRole(role: string): void {
    if (this.saving()) return;
    for (const row of this.#rows) this.resetCell(row, role);
  }

  discard(): void {
    this.#edits.set({});
    this.saveError.set(null);
  }

  save(): void {
    if (this.saving() || !this.dirtyCount()) return;
    const userId = this.#common.user()?.id;
    if (!userId) {
      this.saveError.set('Oturum bilgisi bulunamadı; sayfayı yenileyip tekrar deneyin.');
      return;
    }

    // Yalnızca varsayılandan farklı hücreler gönderilir; liste tamdır, backend eski kayıtların yerine yazar
    const items: MenuPermissionSaveItem[] = [];
    const saved: MenuPermissionMap = {};
    const roleIds = this.#roleIds();
    for (const row of this.#rows) {
      const checked = this.#currentRoles(row);
      for (const role of this.roles()) {
        const isAllowed = checked.includes(role);
        const roleId = roleIds.get(role);
        if (!roleId || isAllowed === seesByDefault(row.nav, role)) continue;
        items.push({ menuUrl: row.url, roleId, isAllowed });
        (saved[row.url] ??= {})[role] = isAllowed;
      }
    }

    this.saving.set(true);
    this.saveError.set(null);
    this.#menuPermission.save(items, userId).subscribe({
      next: () => {
        this.#menuPermission.permissions.set(saved);
        this.#edits.set({});
        this.saving.set(false);
        this.#toast.showToast('Başarılı', 'Menü yetkileri kaydedildi. Diğer kullanıcılarda sayfa yenilenince geçerli olur.', 'success');
      },
      error: err => {
        this.saving.set(false);
        this.saveError.set(incomingErrorMessage(err, 'Menü yetkileri kaydedilemedi.'));
      }
    });
  }
}
