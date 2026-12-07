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
