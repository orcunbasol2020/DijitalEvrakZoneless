import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ScanFolder, ScanFolderState } from '../../src/models/scan-folder.model';
import { scanSourceLabel } from '../../src/services/scanneddocument';

/** Akış adımını yapan: tarama sistemi / evrak takip kendiliğinden ya da kullanıcı */
type Actor = 'auto' | 'user';

interface FlowStep {
  icon: string;
  /** Dijitalleştirme Takip ekranındaki aşama adlarıyla aynı */
  title: string;
  actor: Actor;
  actorLabel: string;
  text: string;
  /** Tarama Klasörleri ekranında belgenin bu adımda göründüğü yer */
  where?: string;
  /** Bu adımdan sonraki bağlantı çizgisinin üstündeki not */
  next?: string;
}

type Tone = 'info' | 'warn' | 'ok' | 'progress' | 'done' | 'danger';

interface StatusDef {
  tone: Tone;
  icon: string;
  label: string;
  meaning: string;
  action?: string;
}

/** Klasör akışında bir klasör: yolları (kaynak başına) ve içindeki dosya sayısı */
interface FolderNode {
  /** path küçük harfle gösterilir; original ipucunda (title) olduğu gibi durur */
  paths: { source: string; path: string; original: string }[];
  count: number | null;
}

/**
 * Tarama servisine ulaşılamadığında şemada gösterilen klasör adları: ScannedDocumentApi'nin canlı ScanStorage
 * ayarı (gelen kutusu kaynak başına Sources'tan; okunan / processed / hatali altında kaynak klasörü).
 */
const DEFAULT_FOLDERS: ScanFolder[] = [
  ['Inbox', 'evrak', 'TarananKurum'], ['Inbox', 'nota', 'TarananNota'],
  ['Okunan', 'evrak', 'okunan/evrak'], ['Okunan', 'nota', 'okunan/nota'],
  ['Processed', 'evrak', 'processed/evrak'], ['Processed', 'nota', 'processed/nota'],
  ['Failed', 'evrak', 'hatali/evrak'], ['Failed', 'nota', 'hatali/nota']
].map(([state, source, folder]) => ({ state: state as ScanFolderState, source, folder, exists: true, files: [] }));

interface CaseDef {
  icon: string;
  title: string;
  text: string;
}

const STATUSES: readonly StatusDef[] = [
  { tone: 'info', icon: 'qr_code_scanner', label: 'QR kod okundu', meaning: 'Evraka bağlanmayı bekliyor.', action: 'Taranmış Evraklar\'dan seçin.' },
  { tone: 'warn', icon: 'edit_note', label: 'Elle eşleştirme bekliyor', meaning: 'Barkod okunamadı; hata değil.', action: 'Evrak numarasını elle girin.' },
  { tone: 'warn', icon: 'how_to_reg', label: 'Elle eşleştirildi', meaning: 'Numara elle girilerek bağlandı.' },
  { tone: 'ok', icon: 'check_circle', label: 'Evrak takibe aktarıldı', meaning: 'Belge evraka bağlandı.', action: 'Bilgileri tamamlayıp kaydedin.' },
  { tone: 'progress', icon: 'cloud_sync', label: 'Aktarımda', meaning: 'Atlas\'a gönderilmek üzere sırada.' },
  { tone: 'done', icon: 'cloud_done', label: 'Tamamlandı', meaning: 'Evrak Atlas\'a aktarıldı.' },
  { tone: 'danger', icon: 'cloud_off', label: 'Atlas hatası', meaning: 'Evrak Atlas\'a aktarılamadı.', action: 'Hata notuna bakıp yeniden deneyin.' }
];

const CASES: readonly CaseDef[] = [
  { icon: 'groups', title: 'Aynı belgeyi iki kişi seçti', text: 'Önce kaydeden alır; diğerine uyarı çıkar.' },
  { icon: 'link_off', title: 'Numaraya daha önce belge bağlanmış', text: 'Belge bağlanmaz, listede kalır. Numarayı kontrol edin.' },
  { icon: 'content_copy', title: 'Aynı belge iki kez tarandı', text: 'Yeni kayıt açılmaz.' },
  { icon: 'delete', title: 'Yanlış taranan belge', text: 'Kayıt Bekleyenler\'de çöp kutusuyla arşive kaldırın; dosya silinmez.' }
];

/**
 * Tarama Klasörleri → "Nasıl çalışır?" ve "Klasör Akışı" sekmeleri; hangisinin gösterileceğini view seçer,
 * iki sekme aynı görsel dili (sfg-*) paylaşır.
 * - Nasıl çalışır?: taranan belgenin evraka bağlanıp Atlas'a aktarılmasına kadarki akışı son kullanıcının
 *   anlayacağı dille ve simgelerle anlatır. Aşama adları ve simgeleri Dijitalleştirme Takip ekranıyla aynıdır.
 * - Klasör Akışı: tarama paylaşımındaki klasörlerin şeması; yollar ve dosya sayıları ekranın aldığı klasör
 *   listesinden gelir (klasör adları ortama göre değişir).
 * Kaynak: backend docs/taranan-belge-sistemi.md ve ScannedDocumentApi'nin ScanStorage ayarı.
 */
@Component({
  selector: 'app-scan-flow-guide',
  imports: [NgTemplateOutlet],
  templateUrl: './scan-flow-guide.html',
  styleUrl: './scan-flow-guide.css',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ScanFlowGuide {
  /** Önceden çekme tur aralığı (sn); durum alınamadıysa backend varsayılanı */
  /** guide: "Nasıl çalışır?" anlatımı; folders: "Klasör Akışı" sekmesindeki tarama klasörleri şeması */
  readonly view = input<'guide' | 'folders'>('guide');
  readonly intervalSeconds = input(15);
  /** Tarama Klasörleri ekranının aldığı klasörler; yollar ortama göre değiştiği için buradan gösterilir */
  readonly folders = input<ScanFolder[]>([]);
  /** Evrak takibe çekilmiş, kaydı bekleyen belge sayısı */
  readonly pulledCount = input<number | null>(null);

  /** Klasör akışı: durum başına yollar ve dosya sayıları; klasörler alınamadıysa sayı yok */
  readonly folderNodes = computed(() => {
    const nodes = {} as Record<ScanFolderState, FolderNode>;
    for (const state of ['Inbox', 'Okunan', 'Processed', 'Failed'] as ScanFolderState[]) {
      nodes[state] = { paths: [], count: null };
    }
    // Klasörler okunamadıysa (tarama servisine ulaşılamıyor) yollar ayardaki varsayılan adlarla gösterilir
    const folders = this.folders().length ? this.folders() : DEFAULT_FOLDERS;
    for (const folder of folders) {
      const node = nodes[folder.state];
      if (!node) continue;
      // Paylaşım yolları büyük/küçük harf duyarsız; tutarlı görünsün diye küçük harf. toLocaleLowerCase('tr')
      // kullanılmaz: "I" → "ı" olur ve yol yanlış görünür.
      node.paths.push({ source: scanSourceLabel(folder.source), path: folder.folder.toLowerCase(), original: folder.folder });
      if (folders !== DEFAULT_FOLDERS) node.count = (node.count ?? 0) + folder.files.length;
    }
    return nodes;
  });
  /** Yollar gerçek değil, varsayılan adlar mı; şemada soluk gösterilir ve not düşülür */
  readonly defaultPaths = computed(() => !this.folders().length);

  readonly statuses = STATUSES;
  readonly cases = CASES;

  readonly steps = computed<FlowStep[]>(() => {
    const interval = this.intervalSeconds();
    return [
      {
        icon: 'scanner', title: 'Tarandı', actor: 'auto', actorLabel: 'Tarayıcı',
        text: 'Etiketli belge taranır.',
        where: 'Gelen Kutusu'
      },
      {
        icon: 'qr_code_scanner', title: 'QR okundu', actor: 'auto', actorLabel: 'Tarama sistemi',
        text: 'Numara okunur, belge havuza alınır.',
        where: 'Havuz',
        next: `${interval} sn'de bir`
      },
      {
        icon: 'move_to_inbox', title: 'Takibe alındı', actor: 'user', actorLabel: 'Siz',
        text: 'Belgeyi seçin ya da QR okutun; belge evraka bağlanır.',
        where: 'Kayıt Bekleyenler'
      },
      {
        icon: 'save', title: 'Kaydedildi', actor: 'user', actorLabel: 'Siz',
        text: 'Evrak bilgilerini tamamlayıp kaydedin.'
      },
      {
        icon: 'publish', title: 'Yayına gönderildi', actor: 'user', actorLabel: 'Siz',
        text: 'Evrak Atlas\'a gönderilmek üzere sıraya girer.'
      },
      {
        icon: 'cloud_done', title: 'Atlas\'a aktarıldı', actor: 'auto', actorLabel: 'Otomatik',
        text: 'Akış tamamlanır.'
      }
    ];
  });
}
