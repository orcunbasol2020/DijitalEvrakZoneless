import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, inject, input, signal } from '@angular/core';
import { AdminDashboardData, outgoingInCargo, outgoingState } from '../admin-dashboard/admin-dashboard-data';
import { isPublished } from '../../../models/publishstatus.model';
import { httpResource } from '@angular/common/http';

type Direction = 'incoming' | 'outgoing';

/** Anlık Durum kartındaki bir yatay çubuk */
interface StatusBar {
  label: string;
  icon: string;
  /** null: sayı alınamadı (çizgi gösterilir) */
  value: number | null;
  /** Çubuğun oranlandığı sayı */
  total: number;
  /** Değerin yanında "/ total" yazılır mı (günlük sayılarda yazılmaz) */
  showTotal: boolean;
}

interface StatusView {
  /** Başlıktaki sayı: gelende bugün gelen, gidende açık evrak */
  total: number;
  totalLabel: string;
  bars: StatusBar[];
}

const INCOMING_DELIVERED = 3;

/**
 * Anlık Durum kartı: Yönetici ve Gelen Evrak panellerinde ortak.
 * Gelen: bugün ön kaydı yapılan, bugün taranan ve bugün Atlas'a aktarılan evrak sayıları (yerel gün; birbirine
 * oranlanır) ile yayınlanmış evraktan teslim alınmayı bekleyenler (bekleyen / yayınlanan).
 * Giden: Teslim Edildi olana kadar açık evrakın nerede beklediği.
 * Veri Yönetici panelinde paneldeki ortak servisten, Gelen Evrak panelinde kartın kendi isteğinden gelir.
 */
@Component({
  selector: 'status-overview',
  standalone: true,
  templateUrl: './status-overview.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class StatusOverview {
  /** Giden verileri ve Gelen/Giden sekmeleri gösterilsin mi (Gelen Evrak panelinde kapalı: yalnızca gelen) */
  readonly showOutgoing = input(true);

  // Yönetici panelinde paneldeki örnek kullanılır; yoksa (Gelen Evrak paneli) kart kendisi yükler
  readonly #data = inject(AdminDashboardData, { optional: true }) ?? new AdminDashboardData();

  readonly loading = this.#data.loading;
  readonly failed = this.#data.failed;
  readonly statusTab = signal<Direction>('incoming');

  /** Panelin Yenile düğmesi için */
  reload(): void {
    this.#data.load();
  }

  // Bugünün sınırları yerel saatle; gün değişince kart yenilendiğinde (load) yeniden hesaplanır
  readonly #today = computed(() => {
    this.#data.incoming();
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + 1);
    return { from, to };
  });

  // Bugün taranan gelen evrak (havuzdaki ve evraka bağlanmış taramalar; nota kaynağı hariç)
  readonly #scanCount = httpResource<number>(() => {
    const { from, to } = this.#today();
    return { url: 'api/ScannedDocuments/GetScanCount', params: { fromUtc: from.toISOString(), toUtc: to.toISOString() } };
  });

  readonly #incomingView = computed<StatusView>(() => {
    const all = this.#data.incoming();
    const { from, to } = this.#today();
    const isToday = (date: string | Date | null | undefined) => {
      if (!date) return false;
      const t = new Date(date).getTime();
      return t >= from.getTime() && t < to.getTime();
    };

    const createdToday = all.filter(d => isToday(d.createdDate)).length;
    const scannedToday = this.#scanCount.hasValue() ? this.#scanCount.value() : null;
    const publishedToday = all.filter(d => isPublished(d) && isToday(d.releaseDate)).length;
    const published = all.filter(d => isPublished(d));
    const awaitingDelivery = published.filter(d => d.status !== INCOMING_DELIVERED).length;

    // Günlük çubuklar birbirine oranlanır (en büyüğü dolu); teslim çubuğu yayınlanan evraka oranlanır
    const dailyMax = Math.max(1, createdToday, scannedToday ?? 0, publishedToday);
    const daily = (label: string, icon: string, value: number | null): StatusBar =>
      ({ label, icon, value, total: dailyMax, showTotal: false });

    return {
      total: createdToday,
      totalLabel: 'bugün gelen evrak',
      bars: [
        daily('Ön kayıt', 'app_registration', createdToday),
        daily('Taranan', 'scanner', scannedToday),
        daily('Atlas\'a aktarılan', 'cloud_done', publishedToday),
        {
          label: 'Teslim alınmayı bekleyen', icon: 'approval_delegation',
          value: awaitingDelivery, total: published.length, showTotal: true,
        },
      ],
    };
  });

  readonly #outgoingView = computed<StatusView>(() => {
    const all = this.#data.outgoing();
    type Doc = (typeof all)[number];
    // Akıştaki yer ve kargo kuralı Bekleyenler kartıyla ortak (admin-dashboard-data)
    const state = outgoingState;
    const open = all.filter(d => state(d) !== 'delivered');
    const total = open.length;
    const bar = (label: string, icon: string, test: (d: Doc) => boolean): StatusBar =>
      ({ label, icon, total, value: open.filter(test).length, showTotal: true });
    const inCargo = outgoingInCargo;

    return {
      total,
      totalLabel: 'açık giden evrak',
      bars: [
        bar('Ön kayıtta', 'app_registration', d => state(d) === 'draft'),
        bar('Gönderildi, teslim bekleyen', 'send', d => state(d) === 'sent'),
        bar('Kargoda', 'local_shipping', inCargo),
        bar('İade edilen', 'undo', d => state(d) === 'returned'),
      ],
    };
  });

  readonly statusView = computed(() =>
    this.statusTab() === 'outgoing' && this.showOutgoing() ? this.#outgoingView() : this.#incomingView()
  );

  pct(value: number | null, total: number): number {
    return value != null && total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
  }

  /**
   * Bekleyen çubuklarında renk doluluğa göre: %50'ye kadar mavi tonları, sonra bordo, tamamı bekliyorsa kırmızı.
   * Günlük sayılar iş yükü değil hacimdir; hep aynı mavi
   */
  barColor(bar: StatusBar): string {
    const base = bar.showTotal ? colorAt(this.pct(bar.value, bar.total) / 100) : STOPS[1].color;
    return `linear-gradient(90deg, ${rgb(base)}, ${rgb(mix(base, WHITE, 0.3))})`;
  }
}

type Rgb = [number, number, number];

const WHITE: Rgb = [255, 255, 255];
// Renk durakları: %50'ye kadar açıktan koyuya mavi, ardından bordo, en doluda kırmızı
const STOPS: { at: number; color: Rgb }[] = [
  { at: 0, color: [56, 189, 248] },   // #38bdf8 açık mavi
  { at: 0.5, color: [29, 78, 216] },  // #1d4ed8 koyu mavi
  { at: 0.75, color: [127, 29, 29] }, // #7f1d1d bordo
  { at: 1, color: [220, 38, 38] },    // #dc2626 kırmızı
];

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [0, 1, 2].map(i => Math.round(a[i] + (b[i] - a[i]) * t)) as Rgb;
}

function colorAt(ratio: number): Rgb {
  const r = Math.min(1, Math.max(0, ratio));
  const upper = STOPS.findIndex(s => s.at >= r);
  if (upper <= 0) return STOPS[0].color;
  const lo = STOPS[upper - 1];
  const hi = STOPS[upper];
  return mix(lo.color, hi.color, (r - lo.at) / (hi.at - lo.at));
}

const rgb = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;
