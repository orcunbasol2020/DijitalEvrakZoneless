import DashboardSwitch from '../dashboard-switch/dashboard-switch';
import { ChangeDetectionStrategy, Component, inject, signal, viewChild, ViewEncapsulation } from '@angular/core';
import { IncomingDocumentTodayStats } from '../../../models/dashboard/IncomingDocumentTodayStats.model';
import { IncomingDocumentService } from '../../../services/incomingdocument';
import { CommonModule, DatePipe, DecimalPipe } from '@angular/common';
import { IncomingDocumentLast30DaysStats } from '../../../models/dashboard/IncomingDocument30DaysStats.model';
import { IncomingDocumentPendingScanStats } from '../../../models/dashboard/IncomingDocumentPendingScanStats.model';
import { IncomingDocumentOcrQueueStats } from '../../../models/dashboard/IncomingDocumentOcrQueueStats.model';
import { RouterLink } from '@angular/router';
import { RoleService } from '../../../services/role-service';
import { AtlasTransferService } from '../../../services/atlas-transfer';
import { catchError, of } from 'rxjs';
import { StatusOverview } from '../status-overview/status-overview';
import { DailySummary } from '../daily-summary/daily-summary';
import { AdminDashboardData } from '../admin-dashboard/admin-dashboard-data';
import { Currentdocument } from '../currentdocument/currentdocument';
import { DeliveryPending } from '../delivery-pending/delivery-pending';

@Component({
  imports: [
    DashboardSwitch,
    DecimalPipe,
    DatePipe,
    CommonModule,
    RouterLink,
    StatusOverview,
    DailySummary,
    Currentdocument,
    DeliveryPending
  ],
  selector: 'app-gelen-evrak-dashboard',
  // Anlık Durum ve Günün Özeti kartlarının ortak verisi; tek seferde yüklenir
  providers: [AdminDashboardData],
  standalone: true,
  templateUrl: './gelen-evrak-dashboard.html',
  styleUrl: '../dashboard.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class GelenEvrakDashboard {
  // Üst şerit
  readonly today = new Date();
  readonly lastUpdated = signal(new Date());
  // Rapor düğmesi yalnızca Raporlar sayfasını açabilen kullanıcıya gösterilir
  readonly canViewReports = inject(RoleService).canViewLimitedPages();

  statsSignal = signal<IncomingDocumentTodayStats>({ todayCount: 0, changePercent: 0 });
  last30DaysStatsSignal = signal<IncomingDocumentLast30DaysStats>({ last30DaysCount: 0, changePercent: 0 });
  private refreshInterval: any;
  private readonly recentCard = viewChild(Currentdocument);
  private readonly deliveryCard = viewChild(DeliveryPending);
  private readonly statusCard = viewChild(StatusOverview);

  constructor(private incomingDocumentService: IncomingDocumentService) { }

  ngOnInit() {
    this.loadTodayStats();
    this.loadLast30DaysStats();
    this.loadPendingScanStats();
    this.loadOcrQueueStats();
    this.loadTransferFailedCount();

    this.refreshInterval = setInterval(() => {
      this.loadTodayStats();
      this.loadLast30DaysStats();
      this.loadPendingScanStats();
      this.loadOcrQueueStats();
      this.loadTransferFailedCount();
    }, 30000);
  }

  ngOnDestroy() {
    if (this.refreshInterval) clearInterval(this.refreshInterval);
  }

  isLoading = false;

  updateCard() {
    const cards = document.querySelectorAll('.ad-stat');

    cards.forEach(card => {
      card.classList.add('updated');
      setTimeout(() => card.classList.remove('updated'), 500);
    });
  }

  async loadTodayStats() {
    this.isLoading = true;
    const stats = await this.incomingDocumentService.loadTodayStats();
    if (stats) this.statsSignal.set(stats);
    this.isLoading = false;
    this.lastUpdated.set(new Date());
    this.updateCard();
  }

  async loadLast30DaysStats() {
    const stats = await this.incomingDocumentService.loadLast30DaysStats();
    if (stats) this.last30DaysStatsSignal.set(stats);
  }

  pendingScanStatsSignal = signal<IncomingDocumentPendingScanStats>({ pendingScanCount: 0, changePercent: 0 });

  async loadPendingScanStats() {
    const stats = await this.incomingDocumentService.loadPendingScanStats();
    if (stats) this.pendingScanStatsSignal.set(stats);
  }

  // Atlas'a aktarılamayan (Aktarım Hatalı) evrak sayısı: yayından sorumlu Gelen Evrak personeli için
  // uyarı şeridi. Ön Kayıt rolü aynı paneli görür ama yayından sorumlu değil; ona gösterilmez.
  readonly showTransferAlert = inject(RoleService).hasAny(['Gelen Evrak', 'Yönetici']);
  readonly transferFailedCount = signal(0);
  readonly #atlasTransfer = inject(AtlasTransferService);

  loadTransferFailedCount() {
    if (!this.showTransferAlert) return;
    // Sayı okunamazsa (yetki, bağlantı) şerit gizli kalır; panelin geri kalanı etkilenmez
    this.#atlasTransfer.getStats().pipe(catchError(() => of(null)))
      .subscribe(s => this.transferFailedCount.set(s?.failed ?? 0));
  }

  ocrQueueStatsSignal = signal<IncomingDocumentOcrQueueStats>({ ocrQueueCount: 0, changePercent: 0 });

  async loadOcrQueueStats() {
    const stats = await this.incomingDocumentService.loadOcrQueueStats();
    //console.log(stats);
    if (stats) this.ocrQueueStatsSignal.set(stats);
  }

  loadAll() {
    this.recentCard()?.reload();
    this.loadTodayStats();
    this.loadLast30DaysStats();
    this.loadPendingScanStats();
    this.loadOcrQueueStats();
    this.loadTransferFailedCount();
    this.deliveryCard()?.reload();
    this.statusCard()?.reload();
  }
}