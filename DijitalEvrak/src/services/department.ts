import { Injectable, inject } from '@angular/core';
import { HttpService } from './http';
import { DepartmentId } from '../models/ids';

/** ComDepartment.DepartmentTypeId */
export const DepartmentType = {
  Merkez: 30006,
  Buyukelcilik: 30001,
  Baskonsolosluk: 30002,
  DaimiTemsilcilik: 30003,
  TicaretOfisi: 30004,
  FahriKonsolosluk: 30005,
} as const;

// Birimler kaynak sistemden (ComDepartment) gelir, salt okunurdur; kimlikleri sayıdır.
export interface DepartmentModel {
  id: DepartmentId;
  name: string;
  // Kısa ad (ör. liste sütunlarında yer kazanmak için); boş olabilir.
  shortName?: string | null;
  parentId?: DepartmentId | null;
  /** DepartmentType değerlerinden biri; merkez birimler 30006 */
  type?: number | null;
  /**
   * Makam seviyesi: 1 Bakan, 2 Bakan Yardımcılığı / Özel Kalem / Sözcülük, 3 Müsteşar Yrd. / Müşavirlik,
   * 4 Genel Müdürlük, 5 Genel Müdür Yardımcılığı, 6 Daire Başkanlığı, 7+ alt birimler; bazılarında boş
   */
  level?: number | null;
  /** Aynı seviyede makam sırası; çoğunda boş */
  sortOrder?: number | null;
  /** Birimin kurumsal e-postası (ComDepartment.Email); kırpılmış, boşsa null */
  email?: string | null;
}

/** "Bakan" birimi: Bakan Yardımcılıkları ve makam birimleri bunun altındadır (ağacın tepesi) */
export const MINISTER_DEPARTMENT_ID = 11082872;

/**
 * Makam sırası: level, sortOrder (boşlar sonda), ad. GetAll zaten bu sırayla döner; ağaçta aynı üst birimin
 * altındakiler de bu sırayla dizilir.
 */
export function compareDepartments(a: DepartmentModel, b: DepartmentModel): number {
  const nullsLast = (x?: number | null, y?: number | null) =>
    (x ?? Number.MAX_SAFE_INTEGER) - (y ?? Number.MAX_SAFE_INTEGER);
  return nullsLast(a.level, b.level) || nullsLast(a.sortOrder, b.sortOrder) || a.name.localeCompare(b.name, 'tr');
}

/** Ada göre eşleştirme için: küçük harf, Türkçe harfler sadeleşir (bazı birim adları ş/ğ/ı'sız kayıtlı) */
function foldName(name: string): string {
  return (name ?? '').toLocaleLowerCase('tr')
    .replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ı/g, 'i').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c');
}

const DAIRE_BASKANLIGI_LEVEL = 6;
const DAIRE_BASKANLIGI_NAME = /daire(si)? baskanligi/;
const SUBE_NAME = /\bsube(si)?\b/;

/**
 * Gelen evrakın "Nereye" seçimi daire başkanlığı ve üstü birimlerle sınırlıdır: daire başkanlığının altındaki
 * şube müdürlükleri ve birimler ile adı şube olanlar listelenmez. Seviye bilgisi tutarsız (daire başkanlığı
 * olup seviyesi 7 ya da boş olanlar var), bu yüzden daire başkanlığı seviye 6 ya da adından tanınır ve bir
 * birimin üst zincirinde daire başkanlığı varsa elenir. Üstü listede olmayan birim üstten bağımsız sayılır.
 */
export function recipientDepartments(list: DepartmentModel[]): DepartmentModel[] {
  const byId = new Map(list.map(d => [String(d.id), d]));
  const isDaire = (d: DepartmentModel) => d.level === DAIRE_BASKANLIGI_LEVEL || DAIRE_BASKANLIGI_NAME.test(foldName(d.name));
  const underDaire = new Map<string, boolean>();

  const isUnderDaire = (d: DepartmentModel): boolean => {
    const key = String(d.id);
    const known = underDaire.get(key);
    if (known !== undefined) return known;
    underDaire.set(key, false); // döngüye karşı
    const parent = d.parentId != null ? byId.get(String(d.parentId)) : undefined;
    const result = !!parent && (isDaire(parent) || isUnderDaire(parent));
    underDaire.set(key, result);
    return result;
  };

  return list.filter(d => !isUnderDaire(d) && !SUBE_NAME.test(foldName(d.name)));
}

@Injectable({ providedIn: 'root' })
export class Department {

  private httpService = inject(HttpService);

  // ✔ Backend route ile uyumlu
  private baseUrl = 'api/Departments';

  /**
   * Varsayılan olarak yalnızca merkez birimler (~600). includeMissions: yurt dışı temsilciliklerimiz de
   * (büyükelçilik, başkonsolosluk ...); kullanıcıların yarısından fazlası temsilciliklerdedir.
   */
  getDepartments(includeMissions = false) {
    return this.httpService.get<DepartmentModel[]>(
      `${this.baseUrl}/GetAll${includeMissions ? '?includeMissions=true' : ''}`
    );
  }
}
