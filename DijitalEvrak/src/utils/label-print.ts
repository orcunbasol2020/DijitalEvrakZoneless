import { create as createQr } from 'qrcode';
import { code128Bars } from './code128';

// Evrak numarası etiketinin ortak ölçü ve baskısı: Etiket Oluştur (A4 ve TSC tekli) ve Evrak Kayıt'taki tek tıkla
// tekli etiket aynı kodu kullanır; etiketler iki ekranda birebir aynı basılır.

/** Etiket biçimi: QR kod ya da Code 128 barkod; Etiket Oluştur'daki son seçim tarayıcıda hatırlanır */
export type LabelFormat = 'qr' | 'barkod';
const FORMAT_STORAGE_KEY = 'qrlist.format';

export function readLabelFormat(): LabelFormat {
  try {
    return localStorage.getItem(FORMAT_STORAGE_KEY) === 'barkod' ? 'barkod' : 'qr';
  } catch {
    return 'qr';
  }
}

export function saveLabelFormat(format: LabelFormat): void {
  try {
    localStorage.setItem(FORMAT_STORAGE_KEY, format);
  } catch {
    // Tarayıcı depolaması kapalıysa seçim yalnızca bu oturumda geçerli
  }
}

export const BARCODE_MAX_MODULE_MM = 0.33;
export const BARCODE_TEXT_SPACING_PT = 1.6;
export const BARCODE_TEXT_GAP_MM = 0.8;
/** pdfmake (Roboto) satır yüksekliği yazı boyunun yaklaşık bu katı */
export const LINE_HEIGHT = 1.17;
/** pdfmake'in qrSizeMm (15 mm) için bastığı QR'ın gerçek ölçüsü: 21 modül × 2 pt ≈ 14,8 mm */
export const QR_BASE_MM = 21 * 2 * 25.4 / 72;
/** Baskıda QR bu ölçeğe küçültülür */
export const QR_SCALE = 0.9;
/** TSC tekli QR etiketinde QR, A4 etiketteki ölçüsünün (QR_BASE_MM × QR_SCALE ≈ 13,3 mm) bu katı (≈ 14,7 mm) */
export const SINGLE_QR_GROW = 1.1;
/** TSC tekli QR etiketinde QR ile altındaki numara arası (mm) */
export const SINGLE_QR_TEXT_GAP_MM = 1.8;

/** Tekli etiket ölçüleri (mm / pt) */
export interface SingleLabelLayout {
  widthMm: number;
  heightMm: number;
  qrTextGapMm: number;
  qrCaptionPt: number;
  qrNumberPt: number;
  barcodeMaxWidthMm: number;
  barcodeHeightMm: number;
  barcodeTextPt: number;
}

/**
 * TSC tekli etiket yazıcısı (rulo): 40 × 30 mm etiket. Yazı ve QR ölçüleri A4 40'lık etiketle (52,5 × 29,7) aynı;
 * barkod en fazla 34 mm (14 haneli numarada çubuk ≈ 0,25 mm), iki yanda ~3 mm sessiz boşluk kalır.
 */
export const TSC_LABEL: SingleLabelLayout = {
  widthMm: 40, heightMm: 30,
  qrTextGapMm: 2.5, qrCaptionPt: 7.15, qrNumberPt: 10.45,
  barcodeMaxWidthMm: 34, barcodeHeightMm: 12, barcodeTextPt: 9
};

/**
 * Tekli etiket yazıcısı (TSC): PDF yerine sayfa ölçüsü CSS ile sabitlenmiş (@page) bir belge yazdırılır.
 * PDF'te Chrome yatay sayfayı "Dikey" düzende döndürüp etiketi iki etikete yayıyordu; @page size verilince
 * yazdırma penceresi yönü ve kâğıt ölçüsünü belgeden alır. Her etiket ayrı sayfadır.
 * Barkodda desteklenmeyen karakter (ör. ş, ğ) varsa hata fırlatır (code128Bars).
 */
export function printSingleLabels(nos: string[], format: LabelFormat, s: SingleLabelLayout = TSC_LABEL): void {
  const width = s.widthMm;
  const height = s.heightMm;
  const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

  // QR: modül başına 1 birimlik viewBox; ardışık koyu modüller tek dikdörtgen
  const qrSvg = (no: string) => {
    const { modules } = createQr(no, { errorCorrectionLevel: 'L' });
    const n = modules.size;
    let rects = '';
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        if (!modules.get(row, col)) continue;
        const start = col;
        while (col + 1 < n && modules.get(row, col + 1)) col++;
        rects += `<rect x="${start}" y="${row}" width="${col - start + 1}" height="1"/>`;
      }
    }
    const size = QR_BASE_MM * QR_SCALE * SINGLE_QR_GROW;
    return `<svg class="qr" viewBox="0 0 ${n} ${n}" width="${size}mm" height="${size}mm" shape-rendering="crispEdges">${rects}</svg>`;
  };

  // Barkod: en ince çubuk en fazla BARCODE_MAX_MODULE_MM, toplam en fazla barcodeMaxWidthMm
  const barcodeSvg = (no: string) => {
    const { bars, modules } = code128Bars(no);
    const module = Math.min(BARCODE_MAX_MODULE_MM, s.barcodeMaxWidthMm / modules);
    const rects = bars.map(b => `<rect x="${b.x}" y="0" width="${b.w}" height="1"/>`).join('');
    return `<svg viewBox="0 0 ${modules} 1" preserveAspectRatio="none" width="${modules * module}mm" height="${s.barcodeHeightMm}mm" shape-rendering="crispEdges">${rects}</svg>`;
  };

  // QR: kod üstte ortalı, altında "Belge Numarası" başlığı ve numara; ölçüler A4 etiketteki gibi
  const label = (no: string) => format === 'barkod'
    ? `<div class="label barcode">${barcodeSvg(no)}<div class="bc-no">${esc(no)}</div></div>`
    : `<div class="label stacked">${qrSvg(no)}<div class="text"><div class="caption">Belge Numarası</div><div class="no">${esc(no)}</div></div></div>`;

  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Etiket</title><style>
    @page { size: ${width}mm ${height}mm; margin: 0; }
    html, body { margin: 0; padding: 0; }
    body { font-family: Roboto, Arial, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .label { box-sizing: border-box; width: ${width}mm; height: ${height}mm; overflow: hidden;
      display: flex; align-items: center; justify-content: center; gap: ${s.qrTextGapMm}mm;
      break-after: page; page-break-after: always; }
    .label:last-child { break-after: auto; page-break-after: auto; }
    .label.barcode { flex-direction: column; gap: ${BARCODE_TEXT_GAP_MM}mm; }
    .label.stacked { flex-direction: column; gap: ${SINGLE_QR_TEXT_GAP_MM}mm; }
    /* Başlık ve numara içerik genişliğinde, ortalı; başlığın harf aralığı yazdırmadan önce numaranın genişliğine açılır */
    .label.stacked .text { display: flex; flex-direction: column; align-items: center; line-height: 1; }
    .label.stacked .no { margin-top: 0.85mm; line-height: 1; white-space: nowrap; }
    .qr { flex: 0 0 auto; }
    .text { text-align: center; line-height: ${LINE_HEIGHT}; white-space: nowrap; }
    .caption { font-size: ${s.qrCaptionPt}pt; font-weight: 700; color: #444; letter-spacing: 0.4pt; }
    .no { font-size: ${s.qrNumberPt}pt; font-weight: 700; margin-top: 0.6mm; }
    .bc-no { font-size: ${s.barcodeTextPt}pt; letter-spacing: ${BARCODE_TEXT_SPACING_PT}pt; line-height: 1; white-space: nowrap; }
    rect { fill: #000; }
  </style></head><body>${nos.map(label).join('')}</body></html>`;

  // Gizli çerçevede yazdırılır; pencere kapanınca çerçeve kaldırılır
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) {
    frame.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  const remove = () => setTimeout(() => frame.remove(), 1000);
  win.addEventListener('afterprint', remove, { once: true });
  // Yazı tipi ve SVG yerleşsin diye kısa bekleme
  setTimeout(() => {
    fitCaptionsToNumber(doc);
    win.focus();
    win.print();
  }, 150);
}

/**
 * TSC tekli QR etiketinde "Belge Numarası" başlığının harf aralığı, yazı kenarları altındaki numarayla aynı genişliğe
 * gelecek kadar açılır. Harf aralığı son harften sonra da eklendiği için o kadar negatif sağ boşlukla ortalanır.
 */
function fitCaptionsToNumber(doc: Document): void {
  const view = doc.defaultView;
  if (!view) return;
  doc.querySelectorAll<HTMLElement>('.label.stacked .text').forEach(text => {
    const caption = text.querySelector<HTMLElement>('.caption');
    const no = text.querySelector<HTMLElement>('.no');
    const len = caption?.textContent?.length ?? 0;
    if (!caption || !no || len < 2) return;
    const spacing = parseFloat(view.getComputedStyle(caption).letterSpacing) || 0;
    const glyphWidth = caption.getBoundingClientRect().width - spacing;
    const extra = (no.getBoundingClientRect().width - glyphWidth) / (len - 1);
    if (extra <= 0) return;
    caption.style.letterSpacing = `${spacing + extra}px`;
    caption.style.marginRight = `${-(spacing + extra)}px`;
  });
}
