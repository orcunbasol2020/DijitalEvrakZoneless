import { ChangeDetectionStrategy, Component, computed, inject, input, signal, ViewEncapsulation } from '@angular/core';
import { isPublished } from '../../../models/publishstatus.model';
import { DatePipe } from '@angular/common';
import { AdminDashboardData, incomingNotaMission, outgoingNotaMissions } from '../admin-dashboard/admin-dashboard-data';
import { ReportChart } from '../../reports/report-chart';

type Period = 'today' | 'week';

/** Pasta dilimi: dönemde kaydedilen evraktan bu türe girenler */
interface Slice {
  label: string;
  value: number;
  color: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Sitenin renk ailesi (Raporlar ile aynı): gelen mavi, giden turkuaz; nota koyu, kurum evrakı açık ton
const C_IN_NOTA = '#0369a1';
const C_IN_KURUM = '#38bdf8';
const C_OUT_NOTA = '#0f766e';
const C_OUT_KURUM = '#2dd4bf';

/** Örnek veri: gelen nota, gelen kurum, giden nota, giden kurum (gün / hafta kaydırıldıkça oynatılır) */
const DEMO: Record<Period, [number, number, number, number]> = {
  today: [12, 21, 8, 14],
  week: [74, 132, 51, 96],
};

/**
 * Günün Özeti: Yönetici ve Gelen Evrak panellerinde ortak. Seçilen gün ya da 7 günlük dönemde kaydedilen
 * gelen ve giden evrakı nota / kurum evrakı ayrımıyla pasta grafikte gösterir; alttaki oklarla önceki /
 * sonraki güne (7 Gün'de önceki / sonraki haftaya) geçilir. Nota kuralı Diplomatik Nota Sayıları ile aynı
 * (misyondan gelen / misyona giden evrak notadır); geri kalanı kurum evrakıdır.
 * Veri paneldeki ortak servisten (AdminDashboardData) gelir. ds-* stilleri dashboard.css'te.
 */
@Component({
  selector: 'daily-summary',
  standalone: true,
  imports: [ReportChart, DatePipe],
  templateUrl: './daily-summary.html',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DailySummary {
  readonly #data = inject(AdminDashboardData);

  /** Gelen nota / kurum evrakı yalnızca yayınlanmışlardan, yayın gününe göre (Yönetici paneli) */
  readonly publishedIncomingOnly = input<boolean>(false);

  readonly loading = this.#data.loading;
  readonly failed = this.#data.failed;
  readonly period = signal<Period>('today');
  /** Bugünden kaç adım geride (0 = bugün / son 7 gün; -1 = dün / önceki 7 gün ...) */
  readonly offset = signal(0);
  /** Başlık ikonuna tıklayınca örnek veriyle gösterim (tasarım denemesi için); tekrar tıklayınca gerçek veri */
  readonly demo = signal(false);

  toggleDemo(): void {
    this.demo.update(v => !v);
  }

  setPeriod(period: Period): void {
    this.period.set(period);
    this.offset.set(0);
  }

  prev(): void {
    this.offset.update(o => o - 1);
  }

  /** Geleceğe geçilmez */
  next(): void {
    this.offset.update(o => Math.min(0, o + 1));
  }

  /** Gösterilen dönem: [from, to) — gün modunda tek gün, 7 Gün modunda bitiş gününü de içeren 7 gün */
  readonly range = computed(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const step = this.period() === 'today' ? 1 : 7;
    const to = today.getTime() + DAY_MS + this.offset() * step * DAY_MS;
    return { from: to - step * DAY_MS, to };
  });

  /** Oklar arasındaki dönem adı (tarih biçimi şablonda) */
  readonly rangeName = computed(() => {
    const o = this.offset();
    if (this.period() === 'today') return o === 0 ? 'Bugün' : o === -1 ? 'Dün' : null;
    return o === 0 ? 'Son 7 gün' : null;
  });

  readonly slices = computed<Slice[]>(() => {
    if (this.demo()) {
      // Her gün / hafta farklı görünsün diye adıma göre oynatılmış örnek değerler
      const o = Math.abs(this.offset());
      const vary = (n: number, i: number) => Math.max(1, Math.round(n * (0.6 + (((o + 1) * (i + 3) * 7) % 9) / 10)));
      const [inNota, inKurum, outNota, outKurum] = DEMO[this.period()].map((n, i) => o === 0 ? n : vary(n, i));
      return [
        { label: 'Gelen nota', value: inNota, color: C_IN_NOTA },
        { label: 'Gelen kurum evrakı', value: inKurum, color: C_IN_KURUM },
        { label: 'Giden nota', value: outNota, color: C_OUT_NOTA },
        { label: 'Giden kurum evrakı', value: outKurum, color: C_OUT_KURUM },
      ];
    }

    const { from, to } = this.range();
    const between = (date: string | Date | null | undefined) => {
      if (!date) return false;
      const t = new Date(date).getTime();
      return t >= from && t < to;
    };

    const missionIds = this.#data.missionIds();
    // Yönetici panelinde gelen evrak yayınlandığı güne göre sayılır (ön kayıt henüz belge değildir);
    // eski yayınlarda yayın tarihi yoksa kayıt tarihine düşülür
    const incoming = this.publishedIncomingOnly()
      ? this.#data.incoming().filter(d => isPublished(d) && between(d.releaseDate || d.createdDate))
      : this.#data.incoming().filter(d => between(d.createdDate));
    const outgoing = this.#data.outgoing().filter(d => between(d.createdDate));
    const inNota = incoming.filter(d => incomingNotaMission(d, missionIds)).length;
    const outNota = outgoing.filter(d => outgoingNotaMissions(d, missionIds).size > 0).length;

    return [
      { label: 'Gelen nota', value: inNota, color: C_IN_NOTA },
      { label: 'Gelen kurum evrakı', value: incoming.length - inNota, color: C_IN_KURUM },
      { label: 'Giden nota', value: outNota, color: C_OUT_NOTA },
      { label: 'Giden kurum evrakı', value: outgoing.length - outNota, color: C_OUT_KURUM },
    ];
  });

  readonly total = computed(() => this.slices().reduce((sum, s) => sum + s.value, 0));

  // Dilimler bitişik, açıktan koyuya hafif degrade; dilimin dışında "Ad: sayı (%pay)" yazar.
  // Üzerine gelince ipucu / büyüme yok (silent): bilgi zaten etiketlerde.
  readonly chartOption = computed(() => ({
    series: [{
      type: 'pie',
      silent: true,
      radius: ['0%', '54%'],
      center: ['50%', '50%'],
      label: {
        show: true,
        position: 'outside',
        formatter: '{b}: {c} (%{d})',
        fontSize: 10.5,
        fontWeight: 700,
        color: '#4b5563',
        distanceToLabelLine: 2,
        // Dar kartta uzun adlar kenara hizalanıp alt satıra kayar, kart dışına taşmaz
        alignTo: 'edge',
        edgeDistance: 2,
        width: 84,
        overflow: 'break',
        lineHeight: 13,
      },
      labelLine: { show: true, length: 6, length2: 4, lineStyle: { opacity: 0.5 } },
      labelLayout: { hideOverlap: true },
      animationType: 'expansion',
      animationDuration: 900,
      animationEasing: 'cubicOut',
      data: this.slices()
        .filter(s => s.value > 0)
        .map(s => ({
          name: s.label,
          value: s.value,
          labelLine: { lineStyle: { color: s.color } },
          itemStyle: {
            color: {
              type: 'linear', x: 0, y: 0, x2: 1, y2: 1,
              colorStops: [{ offset: 0, color: lighten(s.color, 0.2) }, { offset: 1, color: s.color }],
            },
          },
        })),
    }],
  }));

  reload(): void {
    this.#data.load();
  }
}

/** Rengi beyaza doğru açar (t: 0 aynı, 1 beyaz) */
function lighten(hex: string, t: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) + (255 - ((n >> shift) & 255)) * t);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}
