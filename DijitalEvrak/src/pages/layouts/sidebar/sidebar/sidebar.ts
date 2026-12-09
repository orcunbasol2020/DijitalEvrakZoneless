import { Component, inject, signal, computed, ChangeDetectionStrategy, ViewEncapsulation, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { IsActiveMatchOptions, NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { RoleService } from '../../../../services/role-service';
import { MenuPermissionService } from '../../../../services/menu-permission';
import { SearchMenuPipe } from '../../../../pipes/search-menu-pipe';
import { NavigationModel } from '../../../../navigation';
import { AllocationRequestService } from '../../../../services/allocationrequest';

interface NavGroup {
  category: string | null;
  /** Kategori adının Türkçe kurallarına göre büyük harfli hali (CSS text-transform "i" harfini bozar). */
  label: string;
  items: NavigationModel[];
}

interface MiniTooltip {
  text: string;
  top: number;
}

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [FormsModule, RouterLink, RouterLinkActive],
  templateUrl: './sidebar.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class Sidebar {

  private roleService = inject(RoleService);
  private router = inject(Router);
  private readonly allocationRequests = inject(AllocationRequestService);
  private readonly searchPipe = new SearchMenuPipe();

  /** Header'daki bildirim sayacıyla aynı kaynak; "Gelen Evraklar" menüsünün yanında rozet olarak gösterilir. */
  readonly pendingCount = input<number>(0);

  /** "Takip Sistemi" harf harf dağıtılarak "DİJİTAL EVRAK" başlığıyla aynı genişliğe yayılır. */
  readonly subtitleChars = 'Takip Sistemi'.split('');

  /** Menüde ara kutusu; gizliyken search boş kalır, menü süzülmez */

  readonly searchVisible = false;

  /** Madde yalnızca yola göre aktif sayılır; sayfanın kendi sorgu parametreleri (ör. Taranan Evraklar'da
   *  ?klasor=Pulled) maddeyi ve bölüm başlığını seçimsiz bırakmasın */
  readonly activeOptions: IsActiveMatchOptions = { paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored' };

  search = signal<string>("");
  readonly isSearching = computed(() => this.search().trim().length > 0);

  /** Menü Yetkileri ekranında kaydedilen yetkiler gelince menü yeniden hesaplanır (getMenu sinyali okur) */
  navigations = computed(() => this.roleService.getMenu());

  /** Menü öğeleri kategori bazında gruplanır; arama varken filtre uygulanır. */
  readonly groups = computed<NavGroup[]>(() => {
    const items = this.searchPipe.transform(this.navigations(), this.search());
    const groups: NavGroup[] = [];
    let current: NavGroup | null = null;

    for (const item of items) {
      if (item.category) {
        current = { category: item.category, label: item.category.toLocaleUpperCase('tr'), items: [] };
        groups.push(current);
        continue;
      }
      if (!current) {
        current = { category: null, label: '', items: [] };
        groups.push(current);
      }
      current.items.push(item);
    }

    return groups;
  });

  /** Açık sayfanın adresi; seçili sayfanın kategorisi (bölüm başlığı) buna göre vurgulanır */
  private readonly currentUrl = signal(this.router.url);

  /** Açık sayfa (ya da alt sayfası) hangi kategorideyse o; başlık kapalıyken de seçili görünür */
  readonly activeCategory = computed(() => this.categoryOfUrl(this.currentUrl()));

  private static readonly DEFAULT_OPEN_CATEGORY = 'Gelen Evrak';

  // Birim Evrak Sorumlusu'nun menüsü kısa olduğundan tüm kategoriler açık başlar
  // ve kategoriler birbirinden bağımsız açılıp kapanır (akordeon davranışı yok).
  private readonly expandAllByDefault = this.roleService.hasBirimEvrakRole();

  private collapsedCategories = signal<Set<string>>(
    this.expandAllByDefault
      ? new Set<string>()
      : new Set(
          this.roleService.getMenu()
            .map(item => item.category)
            .filter((category): category is string => !!category && category !== Sidebar.DEFAULT_OPEN_CATEGORY)
        )
  );

  constructor() {
    inject(MenuPermissionService).load();
    // Sayfa yenilendiğinde ya da menü dışından (kontrol paneli kısayolları vb.) bir sayfaya
    // gidildiğinde, o sayfanın bulunduğu kategori açık gelir; varsayılan kategoriye dönülmez.
    this.expandCategoryOf(this.router.url);
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), takeUntilDestroyed())
      .subscribe(e => {
        this.currentUrl.set(e.urlAfterRedirects);
        this.expandCategoryOf(e.urlAfterRedirects);
      });
  }

  /** Adresle en uzun eşleşen menü öğesinin kategorisi (alt sayfalar da üst menünün kategorisine düşer). */
  private categoryOfUrl(url: string): string | null {
    const path = url.split(/[?#]/)[0];
    let category: string | null = null;
    let best: { category: string | null; length: number } | null = null;

    for (const item of this.roleService.getMenu()) {
      if (item.category) { category = item.category; continue; }
      if (!item.url || item.url === '/') continue;
      const matches = path === item.url || path.startsWith(item.url + '/');
      if (matches && (!best || item.url.length > best.length)) {
        best = { category, length: item.url.length };
      }
    }
    return best?.category ?? null;
  }

  private expandCategoryOf(url: string): void {
    const category = this.categoryOfUrl(url);
    if (!category || !this.isCategoryCollapsed(category)) return;

    if (this.expandAllByDefault) {
      this.collapsedCategories.update(current => {
        const next = new Set(current);
        next.delete(category);
        return next;
      });
      return;
    }

    const allCategories = this.navigations()
      .map(item => item.category)
      .filter((c): c is string => !!c);
    this.collapsedCategories.set(new Set(allCategories.filter(c => c !== category)));
  }

  isCategoryCollapsed(category: string): boolean {
    return this.collapsedCategories().has(category);
  }

  /** Arama yapılırken tüm gruplar açık gösterilir ki sonuçlar gizli kalmasın. */
  isGroupCollapsed(group: NavGroup): boolean {
    return !!group.category && !this.isSearching() && this.isCategoryCollapsed(group.category);
  }

  toggleCategory(category: string, header: HTMLElement): void {
    if (this.isSearching()) return;
    this.keepHeaderInPlace(header);

    if (this.expandAllByDefault) {
      this.collapsedCategories.update(current => {
        const next = new Set(current);
        next.has(category) ? next.delete(category) : next.add(category);
        return next;
      });
      return;
    }

    const allCategories = this.navigations()
      .map(item => item.category)
      .filter((c): c is string => !!c);

    this.collapsedCategories.update(current => {
      const wasCollapsed = current.has(category);
      return wasCollapsed
        ? new Set(allCategories.filter(c => c !== category))
        : new Set(allCategories);
    });
  }

  /**
   * Akordeonda üstteki açık grup kapanınca tıklanan başlık yukarı kayıp imlecin altından çıkar.
   * Aç/kapa animasyonu (açılış 0.42 sn, styles.css .sb-group-body) boyunca menü kaydırılarak başlık tıklandığı yerde tutulur;
   * kaydırma payı yetmezse (menü zaten en üstteyse) gidebildiği yere kadar gider.
   */
  private keepHeaderInPlace(header: HTMLElement): void {
    const nav = header.closest<HTMLElement>('.sb-nav');
    if (!nav) return;
    const startTop = header.getBoundingClientRect().top;
    const until = performance.now() + 500;
    const step = () => {
      nav.scrollTop += header.getBoundingClientRect().top - startTop;
      if (performance.now() < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  badgeFor(item: NavigationModel): number {
    if (item.url === '/scanlist') return this.pendingCount();
    // Zimmet onayı bekleyen evrak sayısı (zil menüsüyle aynı liste)
    if (item.url === '/zimmet-onaylari') return this.allocationRequests.pendingForMe().length;
    return 0;
  }

  // ----- Mini (yalnız ikon) mod tooltip'i -----
  // Sidebar overflow-y:auto olduğundan içeride absolute tooltip kırpılır;
  // bunun yerine position:fixed tek bir tooltip elemanı kullanılır.
  readonly miniTooltip = signal<MiniTooltip | null>(null);

  showMiniTooltip(event: MouseEvent, text: string | undefined): void {
    if (!text || !document.body.classList.contains('sb-mini')) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.miniTooltip.set({ text, top: rect.top + rect.height / 2 });
  }

  hideMiniTooltip(): void {
    this.miniTooltip.set(null);
  }


}
