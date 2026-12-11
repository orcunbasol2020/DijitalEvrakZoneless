// Bazı QR okuyucular evrak numarasındaki '/' işaretini '.' olarak gönderir
// (ör. 2026.45678923). Okunan / yazılan değer her zaman 2026/45678923
// biçimine çevrilir; ekranda bu hâliyle gösterilir ve arama bununla yapılır.
export function normalizeDocumentNo(value: string): string {
  return value.replace(/\./g, '/');
}

// Geçerli evrak numarası: yıl + '/' + 8 veya 9 hane (ör. 2026/45678923).
// Yanlışlıkla okutulan ürün, kargo, kimlik vb. barkodları ayıklamak için kullanılır.
const DOCUMENT_NO_PATTERN = /^\d{4}\/\d{8,9}$/;

export function isValidDocumentNo(value: string): boolean {
  return DOCUMENT_NO_PATTERN.test(value);
}

// Elle girişte yıl kolaylığı (QR Okut, Taranmış Evraklar): yıl alanın solundaki seçimden gelir, kullanıcı yalnızca
// '/' sonrasını yazar. Seçenekler bu yıl ve geçen yıl (Ocak'ta önceki yılın numarası gelebilir); her açılışta
// bilgisayarın tarihinden hesaplanır.
export function documentYearOptions(): number[] {
  const year = new Date().getFullYear();
  return [year, year - 1];
}

// '/' içeren tam numara (okutma ya da tamamı yazılmış) olduğu gibi kalır; yoksa seçili yıl başa eklenir
export function withDocumentYear(value: string, year: number): string {
  const v = value.trim();
  if (!v) return '';
  return v.includes('/') ? v : `${year}/${v}`;
}
