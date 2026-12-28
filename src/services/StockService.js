import { StockItem } from '../domain/models.js';

// "Influenza", "influenza" and "ınfluenza" must all match, so I, İ, ı and i count as the same letter.
const fold = (text) => text.replace(/[Iİı]/g, 'i').toLowerCase();

const matches = (query, ...fields) => {
  const needle = fold(String(query ?? '').trim());
  return fields.some((field) => fold(field).includes(needle));
};

export class StockService {
  constructor(db) {
    this.db = db;
  }

  listStockItems(depotId = null, query = '') {
    return this.db.prepare(`
      SELECT s.id, s.depot_id AS depotId, s.drug_id AS drugId, s.quantity,
             s.reserved_quantity AS reservedQuantity, s.minimum_level AS minimumLevel,
             p.name AS depotName, p.storage_condition AS storageCondition, d.gtin, d.brand_name AS brandName,
             d.active_ingredient AS activeIngredient, d.strength, d.product_type AS productType
      FROM stock_items s JOIN depots p ON p.id = s.depot_id JOIN drugs d ON d.id = s.drug_id
      WHERE ?1 IS NULL OR s.depot_id = ?1 ORDER BY s.depot_id, d.brand_name`).all(depotId)
      .filter((row) => matches(query, row.gtin, row.brandName, row.activeIngredient))
      .map((row) => {
        const item = new StockItem(row);
        return { ...row, freeQuantity: item.getFreeQuantity(), stockStatus: item.getStatus() };
      });
  }

  listDepotsWithSummary() {
    const items = this.listStockItems();
    return this.db.prepare('SELECT id, name, storage_condition AS storageCondition FROM depots ORDER BY id').all()
      .map((depot) => {
        const own = items.filter((item) => item.depotId === depot.id);
        return {
          ...depot,
          items: own.length,
          freeUnits: own.reduce((sum, item) => sum + item.freeQuantity, 0),
          low: own.filter((item) => item.stockStatus !== 'AVAILABLE').length,
        };
      });
  }

  searchDrugs(query = '') {
    return this.db.prepare(`
      SELECT d.id, d.gtin, d.brand_name AS brandName, d.active_ingredient AS activeIngredient, d.strength,
             d.product_type AS productType, COALESCE(SUM(s.quantity - s.reserved_quantity), 0) AS freeStock
      FROM drugs d LEFT JOIN stock_items s ON s.drug_id = d.id GROUP BY d.id ORDER BY d.brand_name`).all()
      .filter((drug) => matches(query, drug.gtin, drug.brandName, drug.activeIngredient));
  }
}
