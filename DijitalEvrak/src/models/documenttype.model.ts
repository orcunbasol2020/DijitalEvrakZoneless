// Değerler kaynak sistemdeki evrak türü numaralarıdır (9-11 ve 19-23 kullanılmıyor); IncomingDocuments.DocumentTypeId ve
// OutgoingDocuments.Type bu sayıları saklar. Backend: NotaDocumentTypes (Nota 7, ENota 14).
export enum DocumentTypeEnum {
  Yazi = 1,
  ServisNotu = 2,
  OlurBelgesi = 3,
  MakamOluru = 4,
  Genelge = 5,
  EYazi = 6,
  Nota = 7,
  GenelYazi = 8,
  NatoHizmeteOzelYazi = 12,
  Mektup = 13,
  ENota = 14,
  NatoTasnifDisiYazi = 15,
  NatoHizmeteOzelEYazi = 16,
  NatoTasnifDisiEYazi = 17,
  DosyaNotu = 18,
  EpostaDokuman = 24,
  HizmetOluru = 25
}

export const DocumentTypeLabels: Record<DocumentTypeEnum, string> = {
  [DocumentTypeEnum.Yazi]: 'Yazı',
  [DocumentTypeEnum.ServisNotu]: 'Servis Notu',
  [DocumentTypeEnum.OlurBelgesi]: 'Olur Belgesi',
  [DocumentTypeEnum.MakamOluru]: 'Makam Oluru',
  [DocumentTypeEnum.Genelge]: 'Genelge',
  [DocumentTypeEnum.EYazi]: 'e-Yazı',
  [DocumentTypeEnum.Nota]: 'Nota',
  [DocumentTypeEnum.GenelYazi]: 'Genel Yazı',
  [DocumentTypeEnum.NatoHizmeteOzelYazi]: 'Nato Hizmete Özel Yazı',
  [DocumentTypeEnum.Mektup]: 'Mektup',
  [DocumentTypeEnum.ENota]: 'e-Nota',
  [DocumentTypeEnum.NatoTasnifDisiYazi]: 'Nato Tasnif Dışı Yazı',
  [DocumentTypeEnum.NatoHizmeteOzelEYazi]: 'Nato Hizmete Özel e-Yazı',
  [DocumentTypeEnum.NatoTasnifDisiEYazi]: 'Nato Tasnif Dışı e-Yazı',
  [DocumentTypeEnum.DosyaNotu]: 'Dosya Notu',
  [DocumentTypeEnum.EpostaDokuman]: 'Eposta Dokümanı',
  [DocumentTypeEnum.HizmetOluru]: 'Hizmet Oluru'
};

/** Gelen evrak kaydında (Evrak Kayıt, Seri Kayıt) seçilebilen türler; diğerleri bilgi amaçlı tanımda kalır, gösterilmez */
export const INCOMING_DOCUMENT_TYPES: readonly DocumentTypeEnum[] = [DocumentTypeEnum.Yazi, DocumentTypeEnum.Nota];

/** Listede olmayan kayıtlı tür (eski evrak) seçili görünsün diye seçeneklere eklenecek değer; yoksa null */
export function extraIncomingDocumentType(current: number | null | undefined): DocumentTypeEnum | null {
  return current != null && !INCOMING_DOCUMENT_TYPES.includes(current) && DocumentTypeLabels[current as DocumentTypeEnum]
    ? current as DocumentTypeEnum : null;
}

/** Gelen evrak kayıt ekranının tür seçenekleri: Yazı, Nota ve varsa kayıtlı evrağın listede olmayan türü */
export function incomingDocumentTypeOptions(extra: DocumentTypeEnum | null): { value: DocumentTypeEnum; label: string }[] {
  return [...INCOMING_DOCUMENT_TYPES, ...(extra != null ? [extra] : [])]
    .map(value => ({ value, label: DocumentTypeLabels[value] }));
}

/**
 * Nota ve e-Nota aynı türdür; e-Nota yalnızca evrakın web'den geldiğini gösterir. Rapor ve dashboard
 * istatistiklerinde ikisi birlikte "Nota" sayılır.
 */
export function isNotaType(id: number | null | undefined): boolean {
  return id === DocumentTypeEnum.Nota || id === DocumentTypeEnum.ENota;
}

/** İstatistikte kullanılan tür adı: e-Nota da "Nota" */
export function documentTypeStatLabel(id: number | null | undefined): string | undefined {
  return isNotaType(id) ? DocumentTypeLabels[DocumentTypeEnum.Nota] : DocumentTypeLabels[id as DocumentTypeEnum];
}
