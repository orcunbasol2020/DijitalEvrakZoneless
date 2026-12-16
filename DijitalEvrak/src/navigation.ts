export interface NavigationModel {
    title?: string;
    url?: string;
    icon?: string;
    roles?: string[];
    excludeRoles?: string[];
    category?: string;
    /** false: menüde gösterilmez (sayfa ve rota yerinde kalır) */
    visible?: boolean;
}

/**
 * Havale (AI), parametre sayfaları ve Raporlar'ı görmeyen roller. Menü ve rota
 * koruması (app.routes.ts) aynı listeyi kullanır; sayfa adres yazılarak da açılamaz.
 */
export const LIMITED_ROLES = ["Birim Evrak Sorumlusu", "Birim Yöneticisi", "Ön Kayıt"];

export const navigations: NavigationModel[] = [
    {
        title: "Kontrol Paneli",
        url: "/",
        icon: "dashboard",
        excludeRoles: ["Yönetici"]
    },
    {
        // Yöneticide aynı ana sayfa bu adla görünür
        title: "Yönetici Paneli",
        url: "/",
        icon: "dashboard",
        roles: ["Yönetici"]
    },

    {
        category: "Gelen Evrak",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        title: "Ön Kayıt",
        url: "/onkayit",
        icon: "app_registration",
        // Gelen Evrak yetkisi tek başına yetmez; menüde yalnızca Ön Kayıt yetkisi olana görünür
        roles: ["Ön Kayıt"]
    },
    {
        title: "Ön Kayıtlar",
        url: "/onkayitlar",
        icon: "pending_actions",
        roles: ["Gelen Evrak", "Ön Kayıt", "Yönetici"]
    },
    {
        title: "Evrak Kayıt",
        url: "/qrokut",
        icon: "qr_code",
        roles: ["Gelen Evrak", "Ön Kayıt"]
    },
    {
        title: "Seri Kayıt",
        url: "/seri-kayit",
        icon: "playlist_play",
        roles: ["Gelen Evrak"]
    },
    {
        title: "Gelen Evraklar",
        url: "/scanlist",
        icon: "add_notes",
        roles: ["Gelen Evrak"]
    },
    {
        // Birim Evrak Sorumlusu için birim evraklarının hafif listesi; evrak kayıt
        // rolü de olan kullanıcı yukarıdaki tam sürümü görür, bu madde gizlenir.
        // Ön Kayıt yetkisi olan kullanıcı hiçbir "Gelen Evraklar" maddesini görmez.
        title: "Gelen Evraklar",
        url: "/incomingDepartmentDocument",
        icon: "add_notes",
        roles: ["Birim Evrak Sorumlusu", "Birim Yöneticisi"],
        excludeRoles: ["Gelen Evrak", "Ön Kayıt"]
    },
    {
        // Yöneticinin tüm gelen evrak listesi. Başlık yukarıdakilerle aynı: hem Yönetici hem Gelen Evrak rolü
        // olan kullanıcıda menü tekilleştirmesi (RoleService.getMenu) üst rolün bu sürümünü bırakır.
        title: "Gelen Evraklar",
        url: "/documentlist",
        icon: "add_notes",
        roles: ["Yönetici"]
    },
    {
        title: "Taranmış Evraklar",
        url: "/scanneddocument",
        icon: "scanner",
        roles: ["Gelen Evrak"],
        // Menüde yok; Tarama Klasörleri, Dijitalleştirme Takip ve Ana Sayfa'dan açılır
        visible: false
    },
    {
        title: "Havale (AI)",
        url: "/havale",
        icon: "neurology",
        excludeRoles: LIMITED_ROLES,
        // Şimdilik menüde gizli
        visible: false
    },
    {
        title: "OCR Takip",
        url: "/ocrtakip",
        icon: "document_scanner",
        roles: ["Gelen Evrak", "Yönetici"],
        // Şimdilik menüde gizli
        visible: false
    },
    {
        title: "Taranan Evraklar",
        url: "/tarama-klasorleri",
        icon: "folder_open",
        roles: ["Gelen Evrak", "Yönetici"]
    },
    {
        title: "Dijitalleştirme Takip",
        url: "/dijitallestirme-takip",
        icon: "cloud_sync",
        roles: ["Gelen Evrak", "Yönetici"]
    },
    {
        title: "Etiket Oluştur",
        url: "/qrlist",
        icon: "qr_code",
        roles: ["Yönetici"]
    },

    // Giden Evrak menüsü yalnızca Giden Evrak yetkisi olana görünür; Yönetici bu kısıttan muaf
    {
        category: "Giden Evrak",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        title: "Giden Evraklar",
        url: "/gidenevrak/outgoing",
        icon: "local_post_office",
        roles: ["Giden Evrak", "Yönetici"]
    },
    {
        title: "Zarflar",
        url: "/envelope",
        icon: "stacked_email",
        roles: ["Giden Evrak", "Yönetici"]
    },
    {
        title: "Zarf Etiketi",
        url: "/ticket",
        icon: "book",
        roles: ["Giden Evrak", "Yönetici"]
    },
    {
        title: "Teslim Al / Zimmetle",
        url: "/gidenevrak/zimmet",
        icon: "approval_delegation",
        roles: ["Giden Evrak"]
    },
    {
        title: "Kargo Takip",
        url: "/kargo-takip",
        icon: "local_shipping",
        roles: ["Giden Evrak", "Yönetici"],
        // Şimdilik menüde gizli
        visible: false
    },

    // Zimmet işlemleri: rol kısıtı yok, her kullanıcı görür (her kullanıcıya evrak devredilebilir)
    {
        category: "Zimmet",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        title: "Belge Zimmet",
        url: "/zimmet",
        icon: "contract_edit"
    },
    {
        title: "Zimmetlerim",
        url: "/zimmetlerim",
        icon: "assignment_ind"
    },
    {
        title: "Zimmet Onayları",
        url: "/zimmet-onaylari",
        icon: "assignment_turned_in"
    },

    {
        category: "Kullanıcılar",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        title: "Kullanıcılar",
        url: "/users",
        icon: "diversity_3",
        roles: ["Yönetici"]
    },
    {
        title: "Dış Kurum Kullanıcıları",
        url: "/externaluser",
        icon: "contact_emergency",
        roles: ["Yönetici"]
    },
    {
        title: "Roller",
        url: "/users/role",
        icon: "security",
        roles: ["Yönetici"]
    },
    {
        // Yerinde teslim için PIN belirleyen kişiler
        title: "Teslim PIN'leri",
        url: "/users/teslim-pinleri",
        icon: "pin",
        roles: ["Yönetici"]
    },

    {
        category: "Parametreler",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        title: "Birimler",
        url: "/birimler",
        icon: "apartment",
        roles: ["Yönetici"]
    },
    {
        title: "Dış Kurumlar",
        url: "/externalinstitution",
        icon: "moving_ministry",
        roles: ["Yönetici"]
    },
    {
        title: "Diller",
        url: "/parameters/languages",
        icon: "language_chinese_array",
        roles: ["Yönetici"]
    },

    // Yalnızca Yönetici
    {
        category: "Ayarlar & Loglar",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        title: "Uygulama Ayarları",
        url: "/app-settings",
        icon: "tune",
        roles: ["Yönetici"]
    },
    {
        // Rollerin menü / sayfa yetkileri; bu madde Menü Yetkileri ekranında değiştirilemez
        title: "Menü Yetkileri",
        url: "/menu-yetkileri",
        icon: "rule_settings",
        roles: ["Yönetici"]
    },
    {
        title: "Evrak Aktarım",
        url: "/atlas-aktarim",
        icon: "cloud_sync",
        roles: ["Yönetici"]
    },
    {
        title: "Kurum / Birim Aktarımı",
        url: "/com-aktarim",
        icon: "sync_alt",
        roles: ["Yönetici"]
    },
    {
        title: "Hata Logları",
        url: "/error-logs",
        icon: "bug_report",
        roles: ["Yönetici"]
    },
    {
        title: "Kullanıcı Girişleri",
        url: "/users/login-logs",
        icon: "group",
        roles: ["Yönetici"]
    },

    {
        category: "Raporlar",
        title: undefined,
        url: undefined,
        icon: undefined
    },
    {
        // Günlük durum: gelen / giden, teslim bekleyen, geciken ivedi ve birimlerin durumu
        title: "Yönetici Özeti",
        url: "/yonetici-ozeti",
        icon: "space_dashboard",
        roles: ["Yönetici"]
    },
    {
        title: "Raporlar",
        url: "/reports",
        icon: "monitoring",
        roles: ["Yönetici"]
    },
    {
        title: "Nota Raporları",
        url: "/nota-raporlari",
        icon: "public",
        roles: ["Yönetici"]
    }
];