import { HttpErrorResponse } from '@angular/common/http';

/**
 * Giriş tanısı: giriş ekranındaki her adım (seçenekler, Keycloak'a gidiş / dönüş, sunucu girişi) süresi ve sonucuyla
 * kaydedilir. Keycloak'a yönlendirme sayfadan çıktığı için kayıt sessionStorage'da tutulur (yalnızca bu sekme).
 * Giriş ekranında logoya art arda tıklanınca açılan gizli pencere bunu gösterir.
 */
export type DiagStatus = 'ok' | 'fail' | 'info';

export interface DiagStep {
  /** ISO zaman */
  at: string;
  step: string;
  status: DiagStatus;
  detail?: string | null;
  /** İsteğin süresi (ms) */
  ms?: number | null;
}

const STORAGE_KEY = 'loginDiagnostics';
const MAX_STEPS = 40;

export function readDiagSteps(): DiagStep[] {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as DiagStep[]) : [];
  } catch {
    return [];
  }
}

export function logDiagStep(step: string, status: DiagStatus, detail?: string | null, ms?: number | null): DiagStep[] {
  const steps = [...readDiagSteps(), { at: new Date().toISOString(), step, status, detail: detail ?? null, ms: ms ?? null }]
    .slice(-MAX_STEPS);
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(steps)); } catch { /* depolama kapalı olabilir */ }
  return steps;
}

export function clearDiagSteps(): void {
  try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* depolama kapalı olabilir */ }
}

/** Sunucunun girişte döndüğü aşama (LoginStageException) */
const STAGES: Record<string, string> = {
  keycloak: 'Keycloak kod doğrulama',
  kullanici: 'Kullanıcı arama (veritabanı)',
  oturum: 'Oturum açma / giriş kaydı (veritabanı)'
};

/** Sunucunun döndüğü hata türü (LoginStageError.Kind) */
const KINDS: Record<string, string> = {
  'sql-timeout': 'Veritabanı sorgusu zaman aşımına uğradı (kilit ya da yavaş sorgu)',
  'sql-network': 'Veritabanı sunucusuna bağlanılamadı (ağ ya da sunucu kapalı)',
  'sql-login': 'Veritabanı kullanıcı adı / şifresi reddedildi',
  'sql-database': 'Veritabanı açılamadı',
  'sql-pool': 'Veritabanı bağlantı havuzu dolu (uzun süren sorgular bağlantıları tutuyor)',
  'sql': 'SQL hatası',
  'http': 'Keycloak sunucusuna ulaşılamadı',
  'keycloak-timeout': 'Keycloak 30 sn içinde cevap vermedi',
  'timeout': 'Zaman aşımı',
  'other': 'Beklenmeyen hata'
};

/** Sunucu gövdesi Newtonsoft ile PascalCase gelir; camelCase de kabul edilir */
function field(body: unknown, name: string): string | null {
  if (!body || typeof body !== 'object') return null;
  const o = body as Record<string, unknown>;
  const v = o[name] ?? o[name.charAt(0).toLowerCase() + name.slice(1)];
  return v == null ? null : String(v);
}

/** HTTP hatasının tanı penceresindeki açıklaması */
export function describeLoginError(err: HttpErrorResponse): string {
  const body = typeof err.error === 'string' ? safeJson(err.error) : err.error;
  const stage = field(body, 'Stage');
  if (stage) {
    const kind = field(body, 'Kind') ?? 'other';
    const code = field(body, 'Code');
    return `HTTP ${err.status} · Aşama: ${STAGES[stage] ?? stage} · ${KINDS[kind] ?? kind}${code ? ` (kod ${code})` : ''}`;
  }
  switch (err.status) {
    case 0: return 'Sunucuya ulaşılamadı (ağ, proxy ya da tarayıcı isteği kesti; HTTP 0)';
    case 401: return 'HTTP 401 · Keycloak kodu reddetti ya da token doğrulanamadı';
    case 403: return 'HTTP 403 · Kimlik doğrulandı ama kullanıcı sistemde tanımsız ya da pasif';
    case 404: return 'HTTP 404 · Bu giriş yolu sunucuda kapalı';
    case 499: return 'HTTP 499 · İstek tarayıcı tarafından bırakıldı';
    case 502: case 503: case 504:
      return `HTTP ${err.status} · Ağ geçidi: sunucu cevap vermedi (pod kapalı, yeniden başlıyor ya da zaman aşımı)`;
    default: {
      const message = field(body, 'Message');
      return `HTTP ${err.status}${message ? ` · ${message}` : ''}`;
    }
  }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}
