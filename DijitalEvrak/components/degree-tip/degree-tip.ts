import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, input } from '@angular/core';
import { SecurityDegreeBadgeClass, SecurityDegreeIcons, SecurityDegreeLabels } from '../../src/models/securitydegree.model';
import {
  UrgencyDegreeBadgeClass, UrgencyDegreeEnum, UrgencyDegreeInitials, UrgencyDegreeLabels
} from '../../src/models/urgencydegree.model';

/** Kartın konumu ve gösterdiği derece; rozetin mouseenter'ında degreeTipAt ile üretilir */
export interface DegreeTipState {
  x: number;
  y: number;
  below: boolean;
  kind: 'urgency' | 'security';
  value: number;
}

/** Rozetin üzerine gelindiğinde kartın konumu: rozetin üstünde, üstte yer yoksa (kart ~230px) altında */
export function degreeTipAt(event: Event, kind: DegreeTipState['kind'], value: number): DegreeTipState {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const below = rect.top < 250;
  return { x: rect.left + rect.width / 2, y: below ? rect.bottom + 10 : rect.top - 10, below, kind, value };
}

// Dikkat sırası: Yıldırım, Günlüdür, Çok Acele, Acele, İvedi Süreli, Normal (listelerin önceliğe göre sıralamasıyla aynı)
const URGENCY_ORDER: readonly UrgencyDegreeEnum[] = [
  UrgencyDegreeEnum.Lightning, UrgencyDegreeEnum.Dated, UrgencyDegreeEnum.VeryUrgent,
  UrgencyDegreeEnum.Urgent, UrgencyDegreeEnum.UrgentTimeLimited, UrgencyDegreeEnum.Normal
];
const ATTENTION: ReadonlySet<number> = new Set(URGENCY_ORDER.slice(0, 4));

/**
 * İvedilik / gizlilik bilgi kartı (Gelen Evraklar ve Tüm Gelen Evraklar listeleri). Dijitalleştirme Takip'teki
 * süreç kartıyla aynı yaklaşım: liste kaydırılabilir alanda kesilmesin diye sabit konumlu tek kart. Kartta
 * derecenin adı ve tüm derecelerin sıralı listesi bulunur, evrakın derecesi vurgulanır; acil ivedilikte
 * listede öne alındığı belirtilir. Rozet renkleri global degree-tier sınıflarından gelir.
 */
@Component({
  selector: 'app-degree-tip',
  template: `
    @if (view(); as t) {
      <div class="sq-tip" [class.is-below]="t.below" [style.left.px]="t.x" [style.top.px]="t.y" role="tooltip">
        <div class="sq-tip-head">
          <span class="sq-tip-text">
            <span class="sq-tip-label">{{ t.label }}</span>
            <span class="sq-tip-title">{{ t.title }}</span>
          </span>
          @if (t.attention) {
            <span class="sq-tip-chip"><span class="material-symbols-outlined">bolt</span>Acil</span>
          }
        </div>
        <ol class="sq-tip-scale">
          @for (s of t.scale; track s.value) {
            <li [class.is-current]="s.current">
              <span class="degree-badge-circle sq-tip-badge {{ t.badgeClass }} {{ s.tier }}">
                @if (s.icon) {
                  <span class="material-symbols-outlined">{{ s.icon }}</span>
                } @else {
                  {{ s.initial }}
                }
              </span>
              <span class="sq-tip-step">{{ s.label }}</span>
              @if (s.current) {
                <span class="material-symbols-outlined sq-tip-check">check</span>
              }
            </li>
          }
        </ol>
        @if (t.attention) {
          <div class="sq-tip-note">Önceliğe göre sıralamada öne alınır; satırda renkli şeritle işaretlenir.</div>
        }
      </div>
    }
  `,
  styleUrl: './degree-tip.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DegreeTip {
  readonly tip = input<DegreeTipState | null>(null);

  readonly view = computed(() => {
    const tip = this.tip();
    if (!tip) return null;
    if (tip.kind === 'urgency') {
      return {
        ...tip,
        label: 'İvedilik',
        title: UrgencyDegreeLabels[tip.value as UrgencyDegreeEnum] ?? '-',
        attention: ATTENTION.has(tip.value),
        badgeClass: 'urgency-badge',
        scale: URGENCY_ORDER.map(v => ({
          value: v, label: UrgencyDegreeLabels[v], current: v === tip.value,
          tier: UrgencyDegreeBadgeClass[v], initial: UrgencyDegreeInitials[v], icon: null as string | null
        }))
      };
    }
    // Gizlilik yüksekten düşüğe: Kripto ... Tasnif Dışı
    const levels = Object.keys(SecurityDegreeLabels).map(Number).sort((a, b) => b - a) as (keyof typeof SecurityDegreeLabels)[];
    return {
      ...tip,
      label: 'Gizlilik',
      title: SecurityDegreeLabels[tip.value as keyof typeof SecurityDegreeLabels] ?? '-',
      attention: false,
      badgeClass: 'security-badge',
      scale: levels.map(v => ({
        value: v, label: SecurityDegreeLabels[v], current: v === tip.value,
        tier: SecurityDegreeBadgeClass[v], initial: '', icon: SecurityDegreeIcons[v] as string | null
      }))
    };
  });
}
