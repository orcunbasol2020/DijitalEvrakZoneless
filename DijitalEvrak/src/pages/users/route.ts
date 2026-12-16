import { Routes } from "@angular/router";
import { canDeactivateCreate } from "./create/create";
import { roleGuard } from "../../guards/role-guard";

// Kullanıcı yönetimi sayfalarına erişebilen roller
const USER_MANAGEMENT_ROLES = ["Gelen Evrak", "Yönetici"];

const routes: Routes = [
    {
        path: '',
        loadComponent: () => import('./users'),
        canActivate: [roleGuard],
        data: { roles: USER_MANAGEMENT_ROLES }
    },
    {
        // Kullanıcılar kaynak sistemden gelir (ekleme / güncelleme yok); bu sayfada yalnızca roller atanır
        path: 'edit/:id',
        loadComponent: () => import('./create/create'),
        canActivate: [roleGuard],
        canDeactivate: [canDeactivateCreate],
        data: { roles: USER_MANAGEMENT_ROLES }
    },
    {
        // Genel müdürlük bazında Birim Evrak Sorumlusu / Birim Yöneticisi ataması
        path: 'birim-sorumlulari',
        loadComponent: () => import('./birim-sorumlulari/birim-sorumlulari'),
        canActivate: [roleGuard],
        data: { roles: USER_MANAGEMENT_ROLES }
    },
    {
        // Kullanıcının kendi yetkilerini gördüğü sayfa; her oturum açmış kullanıcıya açık
        path: 'profile',
        loadComponent: () => import('./profile/profile')
    },
    {
        path: 'role',
        loadComponent: () => import('./role/role'),
        canActivate: [roleGuard],
        data: { roles: ["Yönetici"] }
    },
    {
        // Sisteme giriş denemeleri (başarılı / başarısız); yalnızca yönetici görür
        path: 'login-logs',
        loadComponent: () => import('./login-logs/login-logs'),
        canActivate: [roleGuard],
        data: { roles: ["Yönetici"] }
    },
    {
        // Yerinde teslim için kişisel teslim PIN'i belirleyenler (PIN'in kendisi dönmez); backend ucu yalnızca yöneticiye açık
        path: 'teslim-pinleri',
        loadComponent: () => import('./teslim-pinleri/teslim-pinleri'),
        canActivate: [roleGuard],
        data: { roles: ["Yönetici"] }
    }
]

export default routes;