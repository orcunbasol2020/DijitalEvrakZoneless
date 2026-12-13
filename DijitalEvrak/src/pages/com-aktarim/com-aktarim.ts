import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FlexiToastService } from 'flexi-toast';
import { firstValueFrom } from 'rxjs';
import GenericModel from '../../../components/generic-model/generic-model';
import { ComSyncRun, ComSyncService, ComSyncStatus } from '../../services/com-sync';
import { ScanPoolInstanceState } from '../../models/scan-pool-import-status.model';

/** Ekran açıkken durumun yenilenme aralığı; tur sürerken / sıradayken daha sık */
const POLL_MS = 30_000;
const ACTIVE_POLL_MS = 5_000;

/** Bitişi olmayan tur bundan eskiyse pod tur ortasında kapanmış sayılır (backend ile aynı) */
const MAX_RUN_MS = 30 * 60_000;

type Overall = 'running' | 'ok' | 'error' | 'off' | 'none';

const OVERALL: Record<Overall, { label: string; icon: string; css: string }> = {
  running: { label: 'Aktarım sürüyor', icon: 'sync', css: 'ok' },
  ok: { label: 'Son tur başarılı', icon: 'check_circle', css: 'ok' },
  error: { label: 'Son tur hatalı', icon: 'warning', css: 'error' },
  off: { label: 'Planlı aktarım kapalı', icon: 'toggle_off', css: 'off' },
  none: { label: 'Henüz tur yok', icon: 'hourglass_empty', css: 'off' }
};

const STATES: Record<ScanPoolInstanceState, string> = {
  Running: 'Tur sürüyor',
  Idle: 'Bekliyor',
  Error: 'Hata',
  Unresponsive: 'Yanıt vermiyor',
  Stopped: 'Kapandı'
};

function time(iso: string | null | undefined): number {
  return iso ? new Date(iso).getTime() : NaN;
}

/**
 * HITIT Com tablolarının (ComAgency, ComDepartment, ComAuthorizationUser) aktarım ekranı: servis durumu, son turlar
 * ve acil durum için elle aktarım. Tur arka planda çalışır; "Şimdi Aktar" hemen döner, sonuç listede belirir.
 * "x dk önce" hesapları yanıttaki serverTimeUtc ile yapılır. Sekme arka plandayken sorgu yapılmaz.
 */
@Component({
  imports: [GenericModel, DatePipe],
  templateUrl: './com-aktarim.html',
  // Durum paneli tarama servisinin kartıyla (sis-*), tablo ve boş durum Hata Logları ile (zl-*, sp-*) aynı dilde
  styleUrls: [
    '../settings/settings.css',
    '../support/support.css',
    '../zimmetlerim/zimmetlerim.css',
    '../../../components/scan-import-status-card/scan-import-status-card.css',
    './com-aktarim.css'
  ],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class ComAktarim {
  readonly #service = inject(ComSyncService);
  readonly #toast = inject(FlexiToastService);

  readonly status = signal<ComSyncStatus | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly loading = signal(true);
  readonly starting = signal(false);
  /** "Şimdi Aktar" ilk tıklamada onay ister */
  readonly confirming = signal(false);
  /** Ayrıntısı açık tur */
  readonly expandedId = signal<string | null>(null);

  /** Sunucu saati − tarayıcı saati (ms) */
  #clockOffset = 0;
  readonly now = signal(Date.now());

  readonly runs = computed(() => this.status()?.runs ?? []);
  readonly latest = computed<ComSyncRun | null>(() => this.runs()[0] ?? null);
  readonly lastSuccess = computed(() => this.runs().find(r => r.succeeded && r.finishedAtUtc) ?? null);
  /** Tur sürüyor: bitmemiş tur satırı ya da turu süren pod (satır, tur başladıktan biraz sonra yazılır) */
  readonly isRunning = computed(() => {
    const run = this.latest();
    return (!!run && !run.finishedAtUtc && this.now() - time(run.startedAtUtc) < MAX_RUN_MS)
      || (this.status()?.instances ?? []).some(i => i.state === 'Running');
  });
  readonly isActive = computed(() => this.isRunning() || !!this.status()?.manualRunPending);

  readonly overall = computed<Overall | null>(() => {
    const s = this.status();
    if (!s) return null;
    if (this.isRunning()) return 'running';
    const run = this.latest();
    if (run?.finishedAtUtc) return run.succeeded ? 'ok' : 'error';
    return s.enabled ? 'none' : 'off';
  });
  readonly overallInfo = computed(() => {
    const o = this.overall();
    return o ? OVERALL[o] : null;
  });

  readonly pods = computed(() => (this.status()?.instances ?? []).filter(i => i.state !== 'Stopped'));

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!document.hidden) await this.load();
        schedule();
      }, this.isActive() ? ACTIVE_POLL_MS : POLL_MS);
    };
    this.load().then(schedule);

    const tick = setInterval(() => { if (!document.hidden) this.now.set(Date.now() + this.#clockOffset); }, 1000);
    const onVisible = () => { if (!document.hidden) this.load(); };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(timer);
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
    });
  }

  async load(): Promise<void> {
    try {
      const data = await firstValueFrom(this.#service.getStatus());
      this.#clockOffset = new Date(data.serverTimeUtc).getTime() - Date.now();
      this.now.set(Date.now() + this.#clockOffset);
      this.status.set({ ...data, instances: data.instances ?? [], runs: data.runs ?? [] });
      this.loadError.set(null);
    } catch (err: any) {
      this.loadError.set(err?.status === 0 ? 'Sunucuya ulaşılamadı.'
        : err?.status === 403 ? 'Bu ekran yalnızca yöneticiye açık.'
        : `Durum alınamadı${err?.status ? ' (' + err.status + ')' : ''}.`);
    } finally {
      this.loading.set(false);
    }
  }

  async runNow(): Promise<void> {
    if (!this.confirming()) {
      this.confirming.set(true);
      return;
    }
    this.confirming.set(false);
    this.starting.set(true);
    try {
      const result = await firstValueFrom(this.#service.run());
      this.#toast.showToast('Aktarım başlatıldı', result?.message || 'Sonucu birkaç dakika içinde listede görünür.', 'success');
    } catch (err: any) {
      const message = err?.error?.message || err?.error?.Message;
      this.#toast.showToast(err?.status === 409 ? 'Bilgi' : 'Hata',
        message || 'Aktarım başlatılamadı.', err?.status === 409 ? 'info' : 'error');
    } finally {
      this.starting.set(false);
      await this.load();
    }
  }

  toggle(run: ComSyncRun): void {
    this.expandedId.set(this.expandedId() === run.id ? null : run.id);
  }

  stateLabel(state: ScanPoolInstanceState): string {
    return STATES[state] ?? state;
  }

  /** Tablo başına satırlar: "ComAgency: 175231 satır, ..." parçaları ayrı satır gösterilir */
  lines(text: string | null): string[] {
    return (text ?? '').split(/(?<=\.)\s+(?=\S)/).filter(Boolean);
  }

  duration(run: ComSyncRun): string {
    const end = run.finishedAtUtc ? time(run.finishedAtUtc) : this.now();
    const seconds = Math.max(0, Math.round((end - time(run.startedAtUtc)) / 1000));
    if (seconds < 60) return `${seconds} sn`;
    return `${Math.floor(seconds / 60)} dk ${seconds % 60} sn`;
  }

  isStale(run: ComSyncRun): boolean {
    return !run.finishedAtUtc && this.now() - time(run.startedAtUtc) >= MAX_RUN_MS;
  }

  ago(iso: string | null | undefined): string {
    const t = time(iso);
    if (isNaN(t)) return '';
    const minutes = Math.max(0, Math.floor((this.now() - t) / 60_000));
    if (minutes < 1) return 'az önce';
    if (minutes < 60) return `${minutes} dk önce`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} saat önce`;
    return `${Math.floor(hours / 24)} gün önce`;
  }

  until(iso: string | null | undefined): string {
    const t = time(iso);
    if (isNaN(t)) return '';
    const minutes = Math.max(0, Math.ceil((t - this.now()) / 60_000));
    if (minutes < 60) return `${minutes} dk sonra`;
    const hours = Math.floor(minutes / 60);
    return `${hours} saat ${minutes % 60} dk sonra`;
  }
}
