import { ChangeDetectionStrategy, Component, computed, inject, ViewEncapsulation } from '@angular/core';
import {
  AdminDashboardData, incomingNotaMission, outgoingInCargo, outgoingState,
} from '../admin-dashboard/admin-dashboard-data';

interface PendingStage {
  name: string;
  value: number;
}

/** Teslim alındı durumu (Anlık Durum ve Teslim Bekleyenler ile aynı) */
const INCOMING_DELIVERED = 3;

/**
 * Bekleyenler: aşamalara göre bekleyen evrak sayıları (Yönetici paneli).
 * Tek bileşim çubuğu (aşamaların payı) + açıklama listesi (sayı ve yüzde).
 * Her evrak tek aşamada sayılır, tarihten bağımsız olarak şu an bekleyenler:
 *   gelen evrak teslim alınmadıysa nota (misyondan gelen) ya da kurum içi bekleyen;
 *   giden evrak gönderilmediyse dış kuruma gönderilmeyi, gönderilmiş ve kargodaysa posta / kargoyu bekler.
 * Nota ve giden evrak akış kuralları Diplomatik Nota Sayıları ve Anlık Durum ile ortak (admin-dashboard-data).
 * pc-* stilleri dashboard.css'ten gelir.
 */
@Component({
  selector: 'pending-chart',
  standalone: true,
  templateUrl: './pending-chart.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class PendingChart {
  readonly #data = inject(AdminDashboardData);

  readonly loading = this.#data.loading;
  readonly failed = this.#data.failed;

  /** Çoktan aza sıralı */
  readonly stages = computed<PendingStage[]>(() => {
    const missionIds = this.#data.missionIds();
    const incoming = this.#data.incoming().filter(d => d.status !== INCOMING_DELIVERED);
    const nota = incoming.filter(d => incomingNotaMission(d, missionIds)).length;
    const outgoing = this.#data.outgoing();

    return [
      { name: 'Kurum içinde teslim alınmayı bekleyen', value: incoming.length - nota },
      { name: 'Teslim alınmayı bekleyen notalar', value: nota },
      { name: 'Posta / kargo bekleyen', value: outgoing.filter(d => outgoingState(d) === 'sent' && outgoingInCargo(d)).length },
      { name: 'Dış kuruma gönderilmeyi bekleyen', value: outgoing.filter(d => outgoingState(d) === 'draft').length },
    ].sort((a, b) => b.value - a.value);
  });

  readonly total = computed(() => this.stages().reduce((sum, s) => sum + s.value, 0));

  /** Petrol rampası: en yüksek aşama en koyu (sistemin lacivert-petrol dili) */
  private readonly palette = ['#0c4a6e', '#0369a1', '#0ea5e9', '#7dd3fc', '#bae6fd'];

  color(index: number): string {
    return this.palette[Math.min(index, this.palette.length - 1)];
  }

  /** Toplam içindeki pay (ipucu) */
  share(stage: PendingStage): number {
    const total = this.total();
    return total > 0 ? Math.round((stage.value / total) * 100) : 0;
  }

  shareTitle(stage: PendingStage): string {
    return `Bekleyenlerin %${this.share(stage)}'i`;
  }

  reload(): void {
    this.#data.load();
  }
}
