import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import GenericModel from '../../../components/generic-model/generic-model';
import { ReportDataService, ReportDataset, ReportDoc } from '../reports/report-data';
import {
  Range, URGENCY_COLORS, URGENCY_ORDER, addDays, change, fromInputDate, inRange, pct, startOfDay, startOfWeek, toInputDate,
} from '../reports/report-utils';
import { isUrgentDegree } from '../../models/teslim-suresi';
import { EXTERNAL_INSTITUTION_TYPE_LABELS, ExternalInstitutionType } from '../../services/external-institution';
import { SecurityDegreeEnum, SecurityDegreeLabels } from '../../models/securitydegree.model';
import { UrgencyDegreeEnum, UrgencyDegreeLabels } from '../../models/urgencydegree.model';

type Preset = 'today' | 'week' | 'month' | 'custom';

/** En çok evrak gelen misyon / kurum listelerinde gösterilen sayı */
const TOP_LIMIT = 5;

/** Misyondan gelen her evrak notadır (Nota Raporları ve Ana Sayfa ile aynı kural); DETSİS kurumları "Kurum" */
const MISSION_LABEL = EXTERNAL_INSTITUTION_TYPE_LABELS[ExternalInstitutionType.Misyon];
const INSTITUTION_LABEL = EXTERNAL_INSTITUTION_TYPE_LABELS[ExternalInstitutionType.Kurum];

/** Gizli sayılan dereceler (Yüksek Öncelikli Evraklar ile aynı küme) ve renkleri */
const SECRET_DEGREES: { degree: SecurityDegreeEnum; color: string }[] = [
  { degree: SecurityDegreeEnum.Confidential, color: '#f59e0b' },
  { degree: SecurityDegreeEnum.TopSecret, color: '#ef4444' },
  { degree: SecurityDegreeEnum.Crypto, color: '#7c3aed' },
];

interface TopItem {
  name: string;
  value: number;
  /** En yüksek değere oranı (çubuk genişliği) */
  share: number;
}

interface DegreeItem {
  name: string;
  value: number;
  color: string;
}

/**
 * Yönetici Özeti: seçili dönemde gelen evrakın genel rakamları. Kaçı nota, kaçı kurum evrakı, en çok evrak
 * gelen misyonlar ve kurumlar, kaçı ivedi, kaçı gizli. Yalnızca iki ayar var (dönem ve birim); tarih her zaman
 * kayıt tarihidir. Veri Raporlar ile aynı servisten ve aynı önbellekten gelir; ayrıntılı analiz Raporlar'dadır.
 */
@Component({
  imports: [GenericModel, RouterLink, DatePipe, DecimalPipe, NgTemplateOutlet],
  templateUrl: './yonetici-ozeti.html',
  styleUrls: ['../home/dashboard.css', '../reports/reports.css', './yonetici-ozeti.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class YoneticiOzeti {
  private readonly dataService = inject(ReportDataService);

  // ---------------------------------------------------------------- Veri
  readonly data = signal<ReportDataset | null>(null);
  readonly loading = signal(true);
  readonly failed = signal(false);

  constructor() {
    // Raporlar'dan kısa süre içinde gelinirse önbellekteki veri kullanılır
    this.reload(true);
  }

  /** Yenile ve Tekrar dene düğmeleri önbelleği atlayıp verileri yeniden çeker. */
  reload(useCache = false): void {
    this.loading.set(true);
    this.failed.set(false);
    this.dataService.load(!useCache).subscribe({
      next: data => {
        this.data.set(data);
        this.loading.set(false);
      },
      error: err => {
        console.error('Yönetici özeti verileri alınamadı:', err);
        this.failed.set(true);
        this.loading.set(false);
      }
    });
  }

  print(): void {
    window.print();
  }

  // ---------------------------------------------------------------- Süzgeçler
  readonly presets: { id: Preset; label: string }[] = [
    { id: 'today', label: 'Bugün' },
    { id: 'week', label: 'Bu Hafta' },
    { id: 'month', label: 'Bu Ay' },
    { id: 'custom', label: 'Özel' },
  ];
  readonly preset = signal<Preset>('today');
  readonly customFrom = signal(toInputDate(addDays(new Date(), -29)));
  readonly customTo = signal(toInputDate(new Date()));
  /** Birim süzgeci (boş: tüm birimler) */
  readonly unitFilter = signal('');

  /** Karşılaştırmada "şu an": verinin yüklendiği an */
  private readonly now = computed(() => this.data()?.loadedAt ?? new Date());

  /** Seçili dönem: [from, to) */
  readonly range = computed<Range>(() => {
    const today = startOfDay(this.now());
    const tomorrow = addDays(today, 1);
    switch (this.preset()) {
      case 'today': return { from: today, to: tomorrow };
      case 'week': return { from: startOfWeek(today), to: tomorrow };
      case 'month': return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: tomorrow };
      case 'custom': {
        const from = fromInputDate(this.customFrom());
        const to = fromInputDate(this.customTo());
        return { from, to: to ? addDays(to, 1) : null };
      }
    }
  });

  /**
   * Karşılaştırma: dün / geçen hafta / geçen ay, ama yalnızca aynı geçen süre kadarı (bugün 10:30'a kadar
   * ↔ dün 10:30'a kadar). Özel aralıkta hemen önceki aynı uzunluktaki aralık.
   */
  private readonly prevRange = computed<Range | null>(() => {
    const r = this.range();
    if (!r.from || !r.to) return null;
    const from = r.from;
    const to = r.to;
    const prevFrom = (() => {
      switch (this.preset()) {
        case 'today': return addDays(from, -1);
        case 'week': return addDays(from, -7);
        case 'month': return new Date(from.getFullYear(), from.getMonth() - 1, 1);
        default: return new Date(from.getTime() - (to.getTime() - from.getTime()));
      }
    })();
    const elapsed = Math.min(to.getTime(), this.now().getTime()) - from.getTime();
    const prevTo = new Date(Math.min(prevFrom.getTime() + Math.max(0, elapsed), from.getTime()));
    return { from: prevFrom, to: prevTo };
  });

  // ---------------------------------------------------------------- Evrak kümeleri
  private inScope(r: Range): ReportDoc[] {
    const unit = this.unitFilter();
    return (this.data()?.docs ?? []).filter(d =>
      (!unit || d.units.some(u => u.id === unit)) && inRange(d.createdDate, r));
  }

  private readonly periodDocs = computed(() => this.inScope(this.range()));
  private readonly prevDocs = computed(() => {
    const r = this.prevRange();
    return r ? this.inScope(r) : [];
  });

  /** Dönemde gelen evrak; aşağıdaki tüm rakamlar bunun üzerinden */
  private readonly incoming = computed(() => this.periodDocs().filter(d => d.direction === 'in'));

  private isSecret(d: ReportDoc): boolean {
    return d.security != null && SECRET_DEGREES.some(s => s.degree === d.security);
  }

  // ---------------------------------------------------------------- Özet kartları
  readonly kpis = computed(() => {
    const inc = this.incoming();
    const prev = this.prevDocs();
    const hasPrev = !!this.prevRange();
    const outgoing = this.periodDocs().length - inc.length;
    const prevIncoming = prev.filter(d => d.direction === 'in').length;
    const prevOutgoing = prev.length - prevIncoming;
    const nota = inc.filter(d => d.institutionType === MISSION_LABEL).length;
    const institution = inc.filter(d => d.institutionType === INSTITUTION_LABEL).length;
    const urgent = inc.filter(d => isUrgentDegree(d.urgency)).length;
    const secret = inc.filter(d => this.isSecret(d)).length;
    return {
      incoming: inc.length,
      incomingChange: hasPrev ? change(inc.length, prevIncoming) : null,
      outgoing,
      outgoingChange: hasPrev ? change(outgoing, prevOutgoing) : null,
      nota,
      notaRate: pct(nota, inc.length),
      institution,
      institutionRate: pct(institution, inc.length),
      urgent,
      urgentRate: pct(urgent, inc.length),
      secret,
      secretRate: pct(secret, inc.length),
    };
  });

  // ---------------------------------------------------------------- En çok evrak gelenler
  private topBy(type: string): TopItem[] {
    const map = new Map<string, { name: string; value: number }>();
    for (const d of this.incoming()) {
      if (d.institutionType !== type) continue;
      const key = d.institutionId ?? d.institutionName;
      const item = map.get(key) ?? { name: d.institutionName, value: 0 };
      item.value++;
      map.set(key, item);
    }
    const list = [...map.values()]
      .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'tr'))
      .slice(0, TOP_LIMIT);
    const max = Math.max(1, ...list.map(i => i.value));
    return list.map(i => ({ ...i, share: Math.round((i.value / max) * 100) }));
  }

  readonly topMissions = computed(() => this.topBy(MISSION_LABEL));
  readonly topInstitutions = computed(() => this.topBy(INSTITUTION_LABEL));
  readonly topLimit = TOP_LIMIT;

  // ---------------------------------------------------------------- İvedilik ve gizlilik dağılımı
  /** Normal dışındaki ivedilikler, en iveditten başlayarak (yalnızca dönemde olanlar) */
  readonly urgencyItems = computed<DegreeItem[]>(() => {
    const inc = this.incoming();
    return URGENCY_ORDER
      .filter(u => u !== UrgencyDegreeEnum.Normal)
      .map(u => ({ name: UrgencyDegreeLabels[u], value: inc.filter(d => d.urgency === u).length, color: URGENCY_COLORS[u] }))
      .filter(i => i.value);
  });

  readonly secretItems = computed<DegreeItem[]>(() => {
    const inc = this.incoming();
    return SECRET_DEGREES
      .map(s => ({ name: SecurityDegreeLabels[s.degree], value: inc.filter(d => d.security === s.degree).length, color: s.color }))
      .filter(i => i.value);
  });

  /** Dağılım çubuğunun genişliği: kalemin toplam içindeki payı */
  shareOf(item: DegreeItem, items: DegreeItem[]): number {
    return pct(item.value, items.reduce((s, i) => s + i.value, 0));
  }
}
