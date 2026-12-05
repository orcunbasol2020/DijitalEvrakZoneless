import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { FlexiToastService } from 'flexi-toast';
import { RoleService } from '../services/role-service';
import { isEditableMenuItem, MenuPermissionService, seesByDefault } from '../services/menu-permission';
import { navigations } from '../navigation';

export const roleGuard: CanActivateFn = async (route, state) => {
  const requiredRoles = route.data['roles'] as string[] | undefined;
  // Menüdeki excludeRoles ile aynı anlam: bu rollerden biri olan kullanıcı sayfayı açamaz
  const excludeRoles = route.data['excludeRoles'] as string[] | undefined;

  // inject'ler await'ten önce: enjeksiyon bağlamı yalnızca senkron kısımda geçerli
  const roleService = inject(RoleService);
  const menuPermission = inject(MenuPermissionService);
  const router = inject(Router);
  const toast = inject(FlexiToastService);

  // Yönetici Menü Yetkileri ekranında bu sayfanın menüsünü değiştirdiyse sayfa girişi de o kayda göre;
  // kaydı olmayan rol için menünün koddaki tanımı esas alınır (ekranda görünen varsayılan)
  await menuPermission.load();
  const path = state.url.split(/[?#]/)[0];
  const nav = navigations.find(n => n.url === path && isEditableMenuItem(n));
  const decided = nav
    ? menuPermission.decide(path, roleService.roles, role => seesByDefault(nav, role))
    : undefined;

  const allowed = decided !== undefined
    ? decided
    : (!requiredRoles?.length || roleService.hasAny(requiredRoles))
      && !(excludeRoles?.length && roleService.hasAny(excludeRoles));

  if (allowed) {
    return true;
  }

  toast.showToast("Hata", "Bu sayfaya erişim yetkiniz yok", "error");
  router.navigateByUrl("/");
  return false;
};
