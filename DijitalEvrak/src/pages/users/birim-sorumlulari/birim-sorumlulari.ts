import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild, ViewEncapsulation } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { httpResource, HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { FlexiToastService } from 'flexi-toast';
import { FlexiTooltipDirective } from 'flexi-tooltip';
import { Observable } from 'rxjs';
import GenericModel from '../../../../components/generic-model/generic-model';
import { UserPhoto } from '../../../components/user-photo/user-photo';
import { DepartmentAssignmentDialog } from '../../../components/department-assignment-dialog/department-assignment-dialog';
import { DepartmentModel } from '../../../services/department';
import { UserService } from '../../../services/user';
import { UserRoleService } from '../../../services/user-role';
import { incomingErrorMessage } from '../../../services/incomingdocument';
import { AutoAllocationOfficerModel, AutoAllocationService, scopeRoot } from '../../../services/auto-allocation';
import { normalizeRoleName, RoleService } from '../../../services/role-service';
import { getUserInitials } from '../../../services/user-avatar';
import { DepartmentId, idKey, sameId } from '../../../models/ids';
import { RoleModel } from '../role/role';
import { UserModel } from '../users';

/** Birim adında ya da kısa adında geçer mi; q küçük harfe çevrilmiş (tr) olmalı */
function matchesDepartment(d: DepartmentModel, q: string): boolean {
  return d.name.toLocaleLowerCase('tr').includes(q) || (d.shortName ?? '').toLocaleLowerCase('tr').includes(q);
}

/**
 * Birim adının başındaki kod (ör. "PRTY Protokol ..." -> "PRTY"). Kaynakta silinmiş eski birimin üst bağı olmadığından
 * genel müdürlüğü bu koddan, aynı kodu taşıyan güncel birim üzerinden bulunur. Kod 3-5 büyük harftir; "Antalya
 * Temsilciliği" gibi kodsuz adlar eşleşmez.
 */
function unitCode(name: string | null | undefined): string | null {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[A-ZÇĞİÖŞÜ]{3,5}$/.test(first) ? first : null;
}

/** Kullanıcı ve birim rolleri (ekranda satır) */
function toPersonRow(user: UserModel): PersonRow {
  const names = new Set((user.roles ?? []).map(r => normalizeRoleName(r.name)));
  return { user, has: { bes: names.has(UNIT_ROLES[0].name), by: names.has(UNIT_ROLES[1].name) } };
}

/** Bu ekranda atanan birim rolleri; anahtar ekrandaki sütun, ad backend'deki rol adı */
const UNIT_ROLES = [
  { key: 'bes', name: 'Birim Evrak Sorumlusu', short: 'Evrak Sorumlusu', icon: 'badge' },
  { key: 'by', name: 'Birim Yöneticisi', short: 'Birim Yöneticisi', icon: 'supervisor_account' }
] as const;
type UnitRoleKey = typeof UNIT_ROLES[number]['key'];

interface GmRow {
  dept: DepartmentModel;
  bes: number;
  by: number;
}

interface PersonRow {
  user: UserModel;
  /** Kişinin birim rolleri (rol anahtarına göre) */
  has: Record<UnitRoleKey, boolean>;
}

/** Rol atama / kaldırma onay penceresinin içeriği */
interface RoleConfirm {
  person: PersonRow;
  key: UnitRoleKey;
  roleName: string;
  roleIcon: string;
  adding: boolean;
  gmName: string;
  becomesAutoOfficer: boolean;
  /** Atanınca yıldızı devraldığı mevcut otomatik zimmet kişisi (birimi genel müdürlüğe daha uzak olan) */
  replacesOfficer: string | null;
  wasAutoOfficer: boolean;
  lastOfficer: boolean;
}

interface UnitGroup {
  dept: DepartmentModel | null;
  name: string;
  people: PersonRow[];
}

/**
 * Kullanıcılar → Birim Sorumluları: her genel müdürlük için Birim Evrak Sorumlusu ve Birim Yöneticisi
 * ataması. Solda genel müdürlükler (atanmış sorumlu sayısıyla; sorumlusu olmayan işaretli), sağda seçilen
 * genel müdürlüğün ve alt birimlerinin personeli; kişi başına iki rol anahtarı.
 * Atama mevcut AssignRoles / RemoveRole uçlarıyla yapılır. Rol değişince kullanıcının oturumu kapanır
 * (backend token'daki rolleri doğrular), bu yüzden her değişiklik onaylatılır.
 * Kapsam: sorumlunun genel müdürlüğün tamamını görmesi backend işidir
 * (degisiklik_notlari/birim_sorumlusu_genel_mudurluk_kapsami.md).
 */
@Component({
  imports: [GenericModel, RouterLink, NgTemplateOutlet, UserPhoto, DepartmentAssignmentDialog, FlexiTooltipDirective],
  templateUrl: './birim-sorumlulari.html',
  styleUrls: ['../../settings/settings.css', './birim-sorumlulari.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class BirimSorumlulari {
  readonly #userService = inject(UserService);
  readonly #userRoleService = inject(UserRoleService);
  readonly #roleService = inject(RoleService);
  readonly #toast = inject(FlexiToastService);
  readonly #router = inject(Router);
  readonly #route = inject(ActivatedRoute);

  readonly unitRoles = UNIT_ROLES;
  /** Gelen Evrak da bu iki rolü atayabilir (backend aynı kuralı uygular) */
  readonly canAssign = this.#roleService.canAssignRole('Birim Evrak Sorumlusu');

  // ---- Veri ----
  readonly departmentsResult = httpResource<DepartmentModel[]>(() => 'api/Departments/GetAll');
  readonly rolesResult = httpResource<RoleModel[]>(() => 'api/Roles/GetAll');

  /** Rol anahtarı → rol id'si (ad normalize edilerek eşlenir) */
  readonly roleIds = computed(() => {
    const ids = {} as Record<UnitRoleKey, string | null>;
    const roles = this.rolesResult.value() ?? [];
    for (const r of UNIT_ROLES) {
      ids[r.key] = roles.find(x => x.isActive && !x.isDeleted && normalizeRoleName(x.name) === r.name)?.id ?? null;
    }
    return ids;
  });

  /** Tüm birimlerdeki mevcut sorumlular (rol başına); genel müdürlük sayıları buradan hesaplanır */
  readonly besHolders = httpResource<UserModel[]>(() => {
    const id = this.roleIds().bes;
    return id ? this.#userService.listUrl({ roleId: id, onlyWithRoles: true }) : undefined;
  });
  readonly byHolders = httpResource<UserModel[]>(() => {
    const id = this.roleIds().by;
    return id ? this.#userService.listUrl({ roleId: id, onlyWithRoles: true }) : undefined;
  });

  readonly #deptById = computed(() => new Map((this.departmentsResult.value() ?? []).map(d => [d.id, d])));
  readonly #deptByKey = computed(() => new Map((this.departmentsResult.value() ?? []).map(d => [idKey(d.id) ?? '', d])));

  /**
   * Birimin kapsam kökü (scopeRoot): kendisi ya da üstündeki ilk genel müdürlük; GM'ye bağlı değilse makam birimine
   * (Bakan, Bakan Yardımcılığı) doğrudan bağlı üst birim (ör. BÖZK). İkisi de yoksa (makam birimlerinin kendisi) null.
   * Ekranda "genel müdürlük" denen satırlar bu köklerdir.
   */
  gmOf(id: DepartmentId | null | undefined): DepartmentId | null {
    if (id == null || !this.#deptById().has(id)) return null;
    const root = scopeRoot(id, this.#deptByKey());
    return root.kind === 'self' ? null : root.id;
  }

  /** Kullanıcının genel müdürlüğü; birimi kaynakta silinmişse birim kodundan (güncel olmayan birimler) */
  gmOfUser(u: UserModel): DepartmentId | null {
    if (u.departmentId == null) return null;
    if (this.#deptById().has(u.departmentId)) return this.gmOf(u.departmentId);
    const code = unitCode(u.departmentName);
    return code ? this.#gmByCode().get(code) ?? null : null;
  }

  readonly #countsByGm = computed(() => {
    const counts = new Map<DepartmentId, { bes: number; by: number }>();
    const add = (users: UserModel[] | undefined, key: UnitRoleKey) => {
      for (const u of users ?? []) {
        if (!u.isActive) continue;
        const gm = this.gmOfUser(u);
        if (gm == null) continue;
        const c = counts.get(gm) ?? { bes: 0, by: 0 };
        c[key]++;
        counts.set(gm, c);
      }
    };
    add(this.besHolders.value(), 'bes');
    add(this.byHolders.value(), 'by');
    return counts;
  });

  readonly gmSearch = signal('');
  /** ?eksik=1 ile açılınca (ör. Uygulama Ayarları'ndaki otomatik zimmet uyarısından) yalnızca sorumlusu olmayanlar */
  readonly onlyMissing = signal(this.#route.snapshot.queryParamMap.get('eksik') === '1');

  readonly gms = computed<GmRow[]>(() => {
    const counts = this.#countsByGm();
    return (this.departmentsResult.value() ?? [])
      // Genel müdürlükler ve GM'siz üst birimler (BÖZK, Teftiş Kurulu ...); ada göre alfabetik
      .filter(d => sameId(this.gmOf(d.id), d.id))
      .sort((a, b) => a.name.localeCompare(b.name, 'tr'))
      .map(dept => ({ dept, bes: counts.get(dept.id)?.bes ?? 0, by: counts.get(dept.id)?.by ?? 0 }));
  });
  readonly missingCount = computed(() => this.gms().filter(g => !g.bes).length);
  /** Üst özet: sorumlusu olan GM sayısı, kapsama yüzdesi ve toplam atanmış kişi */
  readonly coveredCount = computed(() => this.gms().length - this.missingCount());
  readonly coveragePercent = computed(() =>
    this.gms().length ? Math.round(this.coveredCount() / this.gms().length * 100) : 0);
  readonly totalBes = computed(() => this.gms().reduce((n, g) => n + g.bes, 0));
  readonly totalBy = computed(() => this.gms().reduce((n, g) => n + g.by, 0));
  /** Seçim yokken sağda hızlı seçim için sorumlusu olmayan ilk genel müdürlükler */
  readonly missingPreview = computed(() => this.gms().filter(g => !g.bes).slice(0, 8));
  readonly #gmQuery = computed(() => this.gmSearch().trim().toLocaleLowerCase('tr'));

  /**
   * Arama alt birimlerde de yapılır: adı ya da kısa adı eşleşen birimler bağlı oldukları genel müdürlüğe göre
   * toplanır (ör. "bdhd" → BTGM). Değer, listede genel müdürlüğün altında gösterilen eşleşen birim adlarıdır.
   */
  readonly gmSubMatches = computed(() => {
    const q = this.#gmQuery();
    const matches = new Map<DepartmentId, string[]>();
    if (q.length < 2) return matches;
    for (const d of this.departmentsResult.value() ?? []) {
      if (!matchesDepartment(d, q)) continue;
      const gm = this.gmOf(d.id);
      if (gm == null || sameId(gm, d.id)) continue;
      const list = matches.get(gm) ?? [];
      list.push(d.shortName || d.name);
      matches.set(gm, list);
    }
    return matches;
  });

  readonly visibleGms = computed(() => {
    const q = this.#gmQuery();
    const sub = this.gmSubMatches();
    return this.gms().filter(g => (!this.onlyMissing() || !g.bes)
      && (!q || matchesDepartment(g.dept, q) || sub.has(g.dept.id)));
  });

  /** Genel müdürlük kendi adıyla eşleşmediyse altında gösterilecek eşleşen birimler (en fazla 3 ad + kalan sayısı) */
  subMatchText(g: GmRow): string | null {
    const q = this.#gmQuery();
    const names = this.gmSubMatches().get(g.dept.id);
    if (!names?.length || matchesDepartment(g.dept, q)) return null;
    const shown = names.slice(0, 3).join(', ');
    return names.length > 3 ? `${shown} +${names.length - 3}` : shown;
  }
  readonly countsLoading = computed(() => this.besHolders.isLoading() || this.byHolders.isLoading());

  // ---- Seçili genel müdürlük ----
  /** Adres çubuğunda ?gm= ile tutulur; sayfa yenilenince seçim kalır */
  readonly selectedGmId = signal<DepartmentId | null>(Number(this.#route.snapshot.queryParamMap.get('gm')) || null);
  readonly selectedGm = computed(() => this.gms().find(g => g.dept.id === this.selectedGmId()) ?? null);

  readonly peopleResult = httpResource<UserModel[]>(() => {
    const gm = this.selectedGmId();
    return gm ? this.#userService.listUrl({ departmentId: gm, includeSubDepartments: true }) : undefined;
  });

  readonly peopleSearch = signal('');
  /** Pasif personel varsayılan gizli; atanmış rolü olan pasif kişi yine gösterilir (rolü kaldırılabilsin) */
  readonly showInactive = signal(false);

  readonly #people = computed<PersonRow[]>(() => (this.peopleResult.value() ?? []).map(toPersonRow));

  /** Seçili GM'de mevcut sorumlular (üstte kart olarak); güncel olmayan birimdekiler dahil */
  readonly holders = computed(() => [...this.#people(), ...this.#stalePeople()].filter(p => p.has.bes || p.has.by));

  readonly groups = computed<UnitGroup[]>(() => {
    const map = this.#deptById();
    const gmId = this.selectedGmId();
    return this.#groupByUnit(this.#people())
      .map(g => ({ ...g, dept: g.id != null ? map.get(g.id) ?? null : null }))
      // Genel müdürlüğün kendisi en üstte, alt birimler ada göre alfabetik
      .sort((a, b) => Number(b.dept?.id === gmId) - Number(a.dept?.id === gmId)
        || (a.dept && b.dept ? a.name.localeCompare(b.name, 'tr') : a.dept ? -1 : b.dept ? 1 : 0))
      .map(({ dept, name, people }) => ({ dept, name, people }));
  });

  // ---- Güncel olmayan birimler ----
  // Birimi kaynakta silinmiş (eski yapıdan kalmış) kullanıcılar birim ağacında olmadığından genel müdürlüğün
  // personel listesine gelmez. Ayrı istekle alınır, birim kodundan genel müdürlüğe bağlanır ve aktif birimlerden
  // sonra en altta gösterilir; rol buradan da atanır, genel müdürlük kapsamı backend'de aynı koddan çalışır.
  readonly staleResult = httpResource<UserModel[]>(() =>
    this.selectedGmId() ? this.#userService.listUrl({ staleDepartment: true }) : undefined);

  /** Birim kodu -> o kodu taşıyan güncel birimin genel müdürlüğü */
  readonly #gmByCode = computed(() => {
    const map = new Map<string, DepartmentId>();
    for (const d of this.departmentsResult.value() ?? []) {
      const code = unitCode(d.name);
      if (!code || map.has(code)) continue;
      const gm = this.gmOf(d.id);
      if (gm != null) map.set(code, gm);
    }
    return map;
  });

  /** Seçili genel müdürlüğe birim kodundan bağlanan güncel olmayan birimlerdeki kişiler */
  readonly #stalePeople = computed<PersonRow[]>(() => {
    const gmId = this.selectedGmId();
    if (gmId == null) return [];
    const current = this.#deptById();
    return (this.staleResult.value() ?? [])
      // Birimi güncel ağaçta olan kişi bu bölüme girmez (backend süzgeci yoksa gelen sıradan liste de elenir)
      .filter(u => u.departmentId != null && !current.has(u.departmentId) && this.gmOfUser(u) === gmId)
      .map(toPersonRow);
  });

  readonly staleGroups = computed<UnitGroup[]>(() => {
    if (this.selectedGmId() == null) return [];
    return this.#groupByUnit(this.#stalePeople())
      .sort((a, b) => a.name.localeCompare(b.name, 'tr'))
      .map(({ name, people: list }) => ({ dept: null, name, people: list }));
  });

  /** Kişiler birimlerine göre gruplanır (pasif ve arama süzgeci uygulanır); sorumlular grubun üstünde */
  #groupByUnit(rows: PersonRow[]): { id: DepartmentId | null; name: string; people: PersonRow[] }[] {
    const q = this.peopleSearch().trim().toLocaleLowerCase('tr');
    const byDept = new Map<DepartmentId | null, PersonRow[]>();
    for (const p of rows) {
      const u = p.user;
      if (!u.isActive && !this.showInactive() && !p.has.bes && !p.has.by) continue;
      if (q && !`${u.name} ${u.surname} ${u.userName} ${u.titleName ?? ''} ${u.departmentName ?? ''}`
        .toLocaleLowerCase('tr').includes(q)) continue;
      const list = byDept.get(u.departmentId) ?? [];
      list.push(p);
      byDept.set(u.departmentId, list);
    }
    return [...byDept.entries()].map(([id, people]) => ({
      id,
      name: people[0].user.departmentName || 'Birimi tanımsız',
      people: people.sort((a, b) =>
        Number(b.has.bes || b.has.by) - Number(a.has.bes || a.has.by)
        || `${a.user.name} ${a.user.surname}`.localeCompare(`${b.user.name} ${b.user.surname}`, 'tr'))
    }));
  }

  readonly visiblePeopleCount = computed(() =>
    [...this.groups(), ...this.staleGroups()].reduce((n, g) => n + g.people.length, 0));
  readonly activePeopleCount = computed(() => this.#people().filter(p => p.user.isActive).length);

  selectGm(id: DepartmentId): void {
    this.selectedGmId.set(id);
    this.peopleSearch.set('');
    this.#router.navigate([], { relativeTo: this.#route, queryParams: { gm: id }, replaceUrl: true });
  }

  // ---- Atama ----
  /** İşlemi süren kişi + rol ("userId:bes"); aynı anahtara ikinci tık yok sayılır */
  readonly pending = signal<ReadonlySet<string>>(new Set());

  isPending(p: PersonRow, key: UnitRoleKey): boolean {
    return this.pending().has(`${p.user.id}:${key}`);
  }

  toggle(p: PersonRow, key: UnitRoleKey): void {
    const roleId = this.roleIds()[key];
    const userId = p.user.id;
    if (!this.canAssign || !roleId || !userId || this.isPending(p, key)) return;
    const role = UNIT_ROLES.find(r => r.key === key)!;
    const adding = !p.has[key];
    if (adding && !p.user.isActive) return;
    const gm = this.selectedGm()?.dept.name ?? 'genel müdürlük';
    const officer = this.selectedOfficer();
    const isBes = key === 'bes';
    const takesOver = adding && isBes && this.#takesOverAutoOfficer(p);
    this.confirmState.set({
      person: p, key, roleName: role.name, roleIcon: role.icon, adding, gmName: gm,
      // Atanınca GM'nin otomatik zimmet kişisi olacak mı (geçerli kişi yoksa ya da birimi genel müdürlüğe daha yakınsa)
      becomesAutoOfficer: takesOver,
      replacesOfficer: takesOver && officer?.isValid ? officer.userFullName : null,
      // Kaldırılan kişi otomatik zimmet kişisiyse yedek kurala geçilir
      wasAutoOfficer: !adding && isBes && this.isAutoOfficer(p),
      // Son Evrak Sorumlusu kaldırılıyorsa: bu GM'ye yayınlanan evrak artık otomatik zimmetlenemez
      lastOfficer: !adding && isBes && !this.holders().some(h => h.has.bes && !sameId(h.user.id, userId)),
    });
    this.confirmDialog()?.nativeElement.showModal();
  }

  // ---- Rol atama / kaldırma onay penceresi ----
  readonly confirmState = signal<RoleConfirm | null>(null);
  readonly confirmDialog = viewChild<ElementRef<HTMLDialogElement>>('confirmDialog');

  closeConfirm(): void {
    const d = this.confirmDialog()?.nativeElement;
    if (d?.open) d.close();
    this.confirmState.set(null);
  }

  /** Arka plana tıklamak kapatır (dialog'un kendisine düşen tıklama) */
  onConfirmBackdrop(event: MouseEvent): void {
    if (event.target === this.confirmDialog()?.nativeElement) this.closeConfirm();
  }

  applyConfirm(): void {
    const c = this.confirmState();
    if (!c) return;
    this.closeConfirm();
    this.#applyToggle(c.person, c.key, c.adding);
  }

  #applyToggle(p: PersonRow, key: UnitRoleKey, adding: boolean): void {
    const roleId = this.roleIds()[key];
    const userId = p.user.id;
    if (!roleId || !userId) return;
    const role = UNIT_ROLES.find(r => r.key === key)!;
    const who = `${p.user.name} ${p.user.surname}`;
    // İstekten önce hesaplanır: yanıt gelince liste yenilenmeden önceki duruma göre karar verilir
    const takesOver = adding && key === 'bes' && this.#takesOverAutoOfficer(p);
    {
      const token = `${userId}:${key}`;
      this.pending.update(s => new Set(s).add(token));
      const request: Observable<unknown> = adding
        ? this.#userRoleService.assignRoles(userId, [roleId])
        : this.#userRoleService.removeRole(userId, roleId);
      request.subscribe({
        next: () => {
          this.#done(token);
          this.#toast.showToast('Başarılı', adding ? `${who}: ${role.name} atandı` : `${who}: ${role.name} kaldırıldı`, 'success');
          // Yeni Evrak Sorumlusu, GM'de geçerli bir otomatik zimmet kişisi yoksa ya da birimi genel müdürlüğe daha
          // yakınsa o olur (yıldız dolu gelir); aynı ya da daha yakın birimdeki geçerli kişi ezilmez
          const gmId = this.selectedGmId();
          if (gmId != null && takesOver) {
            this.#autoAllocation.set(gmId, userId).subscribe({
              next: () => this.#reload(),
              // Rol atandı; yalnızca otomatik zimmet kişisi yapılamadı (yıldızla elle seçilebilir)
              error: () => this.#reload()
            });
            return;
          }
          this.#reload();
        },
        error: (err: HttpErrorResponse) => {
          this.#done(token);
          // 403'te backend nedenini yazar (ör. Gelen Evrak'ın dokunamadığı rol); policy 403'ünde gövde boş
          this.#toast.showToast('Hata', incomingErrorMessage(err, err?.status === 403
            ? 'Bu rolü değiştirme yetkiniz yok'
            : 'Rol güncellenemedi'), 'error');
          this.#reload();
        }
      });
    }
  }

  #done(token: string): void {
    this.pending.update(s => {
      const next = new Set(s);
      next.delete(token);
      return next;
    });
  }

  #reload(): void {
    this.officersResult.reload();
    this.peopleResult.reload();
    this.staleResult.reload();
    this.besHolders.reload();
    this.byHolders.reload();
  }

  // ---- Yayında otomatik zimmet kişisi (GM başına bir Birim Evrak Sorumlusu) ----
  // Uç yoksa (backend çıkmadan, 404) bölüm hiç görünmez.
  readonly #autoAllocation = inject(AutoAllocationService);
  readonly officersResult = httpResource<AutoAllocationOfficerModel[]>(() => this.#autoAllocation.listUrl);
  readonly autoAllocationAvailable = computed(() => this.officersResult.hasValue());
  /** Seçili GM'nin otomatik zimmet kişisi */
  // Kimlikler sameId ile karşılaştırılır: kullanıcı listesindeki Guid ile bu uçtaki Guid'in harf büyüklüğü,
  // birim kimliğinde sayı / metin biçimi farklı gelebiliyor (=== ile yıldız kaydedildiği halde dolmuyordu)
  readonly selectedOfficer = computed(() => {
    const gm = this.selectedGmId();
    return (this.officersResult.value() ?? []).find(o => sameId(o.departmentId, gm)) ?? null;
  });
  readonly officerPending = signal(false);

  /**
   * Birimin genel müdürlüğe uzaklığı: genel müdürlüğün kendisi 0, GMY 1, daire başkanlığı 2 ...; ağaçta olmayan
   * (güncel olmayan) birimler en uzak sayılır. Backend yedek kuralı da aynı sırayla seçer: önce GM'nin kendi
   * personeli, yoksa alt birimler.
   */
  #depthInGm(u: UserModel): number {
    const map = this.#deptById();
    const gmId = this.selectedGmId();
    let d = u.departmentId != null ? map.get(u.departmentId) : undefined;
    for (let depth = 0; d && depth < 20; depth++) {
      if (sameId(d.id, gmId)) return depth;
      d = d.parentId != null ? map.get(d.parentId) : undefined;
    }
    return Number.POSITIVE_INFINITY;
  }

  /**
   * Yeni Evrak Sorumlusu otomatik zimmet kişisi olur mu: geçerli kişi yoksa ya da birimi genel müdürlüğe mevcut
   * kişininkinden daha yakınsa (ör. GMY'deki kişi yıldızlıyken genel müdürlüğün kendi personeline atanınca)
   */
  #takesOverAutoOfficer(p: PersonRow): boolean {
    if (!this.autoAllocationAvailable()) return false;
    const officer = this.selectedOfficer();
    if (!officer || !officer.isValid) return true;
    const current = this.holders().find(h => sameId(h.user.id, officer.userId));
    return !!current && this.#depthInGm(p.user) < this.#depthInGm(current.user);
  }

  isAutoOfficer(p: PersonRow): boolean {
    const o = this.selectedOfficer();
    return !!o && sameId(o.userId, p.user.id);
  }

  /** Başlıktaki "Kaldır": seçili GM'nin otomatik zimmet kişisini kaldırır (yedek kural devreye girer) */
  clearAutoOfficer(): void {
    const gm = this.selectedGmId();
    const o = this.selectedOfficer();
    if (!this.canAssign || gm == null || !o || this.officerPending()) return;
    this.officerPending.set(true);
    this.#autoAllocation.clear(gm).subscribe({
      next: res => {
        this.officerPending.set(false);
        this.#toast.showToast('Başarılı', res?.message || 'Otomatik zimmet kişisi kaldırıldı.', 'success');
        this.officersResult.reload();
      },
      error: (err: HttpErrorResponse) => {
        this.officerPending.set(false);
        this.#toast.showToast('Hata', incomingErrorMessage(err, 'Otomatik zimmet kişisi kaldırılamadı'), 'error');
      }
    });
  }

  /** Yıldız: seçili değilse bu kişiyi otomatik zimmet kişisi yap, seçiliyse kaldır */
  toggleAutoOfficer(p: PersonRow): void {
    const gm = this.selectedGmId();
    const userId = p.user.id;
    if (!this.canAssign || gm == null || !userId || this.officerPending()) return;
    const clearing = this.isAutoOfficer(p);
    const who = `${p.user.name} ${p.user.surname}`;
    this.officerPending.set(true);
    const request = clearing ? this.#autoAllocation.clear(gm) : this.#autoAllocation.set(gm, userId);
    request.subscribe({
      next: res => {
        this.officerPending.set(false);
        this.#toast.showToast('Başarılı', res?.message || (clearing
          ? 'Otomatik zimmet kişisi kaldırıldı.'
          : `${who} otomatik zimmet kişisi yapıldı.`), 'success');
        this.officersResult.reload();
      },
      error: (err: HttpErrorResponse) => {
        this.officerPending.set(false);
        this.#toast.showToast('Hata', incomingErrorMessage(err, err?.status === 403
          ? 'Bu işlem için yetkiniz yok' : 'Otomatik zimmet kişisi kaydedilemedi'), 'error');
      }
    });
  }

  /** Birim düzeltme penceresi açık olan kişi; birim değişince liste ve sayılar yenilenir */
  readonly deptUser = signal<UserModel | null>(null);

  onDeptDialogClosed(changed: boolean): void {
    this.deptUser.set(null);
    if (changed) this.#reload();
  }

  initials(user: UserModel): string {
    return getUserInitials(user);
  }

  displayName(d: DepartmentModel): string {
    return d.shortName ? `${d.name} (${d.shortName})` : d.name;
  }
}
