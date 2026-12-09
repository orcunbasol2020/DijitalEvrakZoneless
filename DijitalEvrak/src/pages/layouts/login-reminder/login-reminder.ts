import { ChangeDetectionStrategy, Component, computed, effect, inject, OnInit, signal, untracked, ViewEncapsulation } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import { catchError, forkJoin, of, switchMap } from 'rxjs';
import { DepartmentScopeService } from '../../../services/department-scope';
import { Common } from '../../../services/common';
import { RoleService } from '../../../services/role-service';
import { IncomingDocumentService } from '../../../services/incomingdocument';
import { AllocationRequestService } from '../../../services/allocationrequest';
import { allocationRequestOperationLabel } from '../../../models/allocationrequest.model';
import { NotificationService } from '../../../services/notification';
import { NotificationModel, NotificationTypeEnum, NotificationTypeIcons, NotificationTypeTones } from '../../../models/notification.model';

interface DeliveryStats {
  pending: number;
  total: number;
}

type ReminderTab = 'onay' | 'teslim' | 'bildirim';

interface ReminderTabItem {
  key: ReminderTab;
  label: string;
  icon: string;
  count: number;
}

// Girişten hemen sonra açılan tek hatırlatma popup'ı. Birden fazla hatırlatma aynı
// anda üst üste açılmasın diye hepsi burada toplanır; birden fazlaysa her biri ayrı sekmede,
// yalnızca içeriği olan sekme görünür, hiçbiri yoksa popup açılmaz:
//  - Zimmet onayınızı bekleyen evraklar (her kullanıcı), evraklar tek tek listelenir
//  - Teslim alınmayı bekleyen birim evrakları (Birim Evrak Sorumlusu)
//  - Geciken zimmet onayı bildirimleri (devrettiğiniz evrak alıcıda bekliyor); diğer bildirimler
//    popup'ta gösterilmez, zil menüsünde ve Bildirimler sekmesinde kalır
// Popup her girişte bir kez açılır: login bayrağı bırakır, burada okunup silinir.
@Component({
  selector: 'app-login-reminder',
  imports: [DatePipe],
  templateUrl: './login-reminder.html',
  styleUrl: './login-reminder.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LoginReminder implements OnInit {
  static readonly LOGIN_FLAG = 'loginReminderPopup';
  private static readonly APPROVAL_PREVIEW = 5;

  private readonly common = inject(Common);
  private readonly roleService = inject(RoleService);
  private readonly incomingDocumentService = inject(IncomingDocumentService);
  private readonly departmentScope = inject(DepartmentScopeService);
  private readonly allocationRequests = inject(AllocationRequestService);
  private readonly notificationService = inject(NotificationService);
  private readonly router = inject(Router);

  readonly visible = signal(false);
  readonly user = computed(() => this.common.user());
  readonly operationLabel = allocationRequestOperationLabel;

  // Zimmet onayları: ortak listeden (onaylandıkça zil ve menü rozetiyle birlikte güncellenir)
  readonly approvals = this.allocationRequests.pendingForMe;
  readonly approvalPreview = computed(() => this.approvals().slice(0, LoginReminder.APPROVAL_PREVIEW));
  readonly approvalMore = computed(() => this.approvals().length - this.approvalPreview().length);

  // Birim teslim bekleyenler: Birim Gelen Evrakları ekranındaki "Teslim Alınmayı Bekleyenler" süzgeciyle aynı sayım
  readonly delivery = signal<DeliveryStats | null>(null);
  readonly deliveryPercent = computed(() => {
    const d = this.delivery();
    return d?.total ? Math.round((d.pending / d.total) * 100) : 0;
  });

  // Yalnızca okunmamış geciken zimmet onayı bildirimleri. Açılıştaki hali sabitlenir: ilk
  // görüldüklerinde okundu sayılıp ortak listeden düşseler de popup'ta kalırlar.
  readonly notifications = signal<NotificationModel[]>([]);
  readonly notificationPreview = computed(() => this.notifications().slice(0, LoginReminder.NOTIFICATION_PREVIEW));
  readonly notificationMore = computed(() => this.notifications().length - this.notificationPreview().length);
  private static readonly NOTIFICATION_PREVIEW = 5;

  readonly hasApprovals = computed(() => this.approvals().length > 0);
  readonly hasDelivery = computed(() => (this.delivery()?.pending ?? 0) > 0);
  readonly hasNotifications = computed(() => this.notifications().length > 0);
  readonly sectionCount = computed(() =>
    [this.hasApprovals(), this.hasDelivery(), this.hasNotifications()].filter(Boolean).length);

  // Birden fazla bölüm varsa her biri ayrı sekmede; yalnızca içeriği olan sekme görünür.
  // Seçili sekme boşalırsa (ör. bildirimler okundu) ilk dolu sekmeye geçilir.
  readonly tabs = computed<ReminderTabItem[]>(() => {
    const tabs: ReminderTabItem[] = [];
    if (this.hasApprovals()) tabs.push({ key: 'onay', label: 'Zimmet Onayları', icon: 'assignment_turned_in', count: this.approvals().length });
    if (this.hasDelivery()) tabs.push({ key: 'teslim', label: 'Birim Evrakları', icon: 'pending_actions', count: this.delivery()!.pending });
    if (this.hasNotifications()) tabs.push({ key: 'bildirim', label: 'Geciken Onaylar', icon: 'schedule', count: this.notifications().length });
    return tabs;
  });
  private readonly selectedTab = signal<ReminderTab | null>(null);
  readonly activeTab = computed<ReminderTab | null>(() => {
    const tabs = this.tabs();
    const selected = this.selectedTab();
    return tabs.some(t => t.key === selected) ? selected : (tabs[0]?.key ?? null);
  });

  // Gecikme bildirimleri sekmesi ilk göründüğünde okundu işaretlenir
  private notificationsMarked = false;
  private readonly markNotificationsOnFirstView = effect(() => {
    if (!this.visible() || this.activeTab() !== 'bildirim' || this.notificationsMarked) return;
    this.notificationsMarked = true;
    untracked(() => {
      const userId = this.user()?.id;
      if (!userId) return;
      for (const n of this.notifications()) this.notificationService.markAsRead(n.id, userId);
    });
  });

  selectTab(tab: ReminderTab): void {
    this.selectedTab.set(tab);
  }

  readonly title = computed(() => {
    if (this.sectionCount() > 1) return 'Bekleyen İşleriniz';
    if (this.hasApprovals()) return 'Zimmet Onayınızı Bekleyen Evraklar';
    if (this.hasDelivery()) return 'Teslim Alınmayı Bekleyen Evraklar';
    return 'Geciken Zimmet Onayları';
  });

  notificationIcon(n: NotificationModel): string {
    return NotificationTypeIcons[n.type as NotificationTypeEnum] ?? 'notifications';
  }

  notificationTone(n: NotificationModel): string {
    return NotificationTypeTones[n.type as NotificationTypeEnum] ?? 'is-muted';
  }

  ngOnInit(): void {
    const userId = this.user()?.id;
    if (!userId || !LoginReminder.consumeLoginFlag()) return;

    // Birim sorumlusu: genel müdürlüğünün tamamındaki teslim bekleyenler (DepartmentScopeService)
    const delivery$ = this.roleService.hasBirimEvrakRole()
      ? this.departmentScope.unitFilter$().pipe(
          switchMap(f => f ? this.incomingDocumentService.getDepartmentDeliveryStats(f.departmentId, f.includeSubDepartments) : of(null)),
          catchError(err => {
            console.error('Teslim bekleyen evraklar alınamadı:', err);
            return of(null);
          }))
      : of(null);

    // İki kaynak da gelince tek seferde karar verilir; böylece popup içerik eklenerek büyümez
    forkJoin({
      approvals: this.allocationRequests.refreshPendingForMe(userId),
      notifications: this.notificationService.refreshUnread(userId),
      delivery: delivery$
    }).subscribe(({ approvals, notifications, delivery }) => {
      this.delivery.set(delivery);
      this.notifications.set(notifications.filter(n =>
        !n.isRead && Number(n.type) === NotificationTypeEnum.ZimmetOnayGecikme));
      if (approvals.length > 0 || (delivery?.pending ?? 0) > 0 || this.hasNotifications()) this.visible.set(true);
    });
  }

  private static consumeLoginFlag(): boolean {
    try {
      if (sessionStorage.getItem(LoginReminder.LOGIN_FLAG) !== '1') return false;
      sessionStorage.removeItem(LoginReminder.LOGIN_FLAG);
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.visible.set(false);
  }

  goToApprovals(): void {
    this.visible.set(false);
    this.router.navigate(['/zimmet-onaylari']);
  }

  // Gecikme bildirimi devredene gider; bekleyen talepleri Gönderdiklerim sekmesinde
  goToNotifications(): void {
    this.visible.set(false);
    this.router.navigate(['/zimmet-onaylari'], { queryParams: { sekme: 'gonderilen' } });
  }

  goToPendingDocuments(): void {
    this.visible.set(false);
    this.router.navigate(['/incomingDepartmentDocument'], { queryParams: { filtre: 'teslim-bekleyen' } });
  }
}
