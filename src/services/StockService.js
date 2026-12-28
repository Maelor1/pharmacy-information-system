import { StockItem } from '../domain/models.js';
import { transaction } from '../db/database.js';
import { badRequest, conflict, forbidden, notFound } from '../domain/errors.js';
import { parseInvoice } from './InvoiceParser.js';

// "Influenza", "influenza" and "ınfluenza" must all match, so I, İ, ı and i count as the same letter.
const fold = (text) => text.replace(/[Iİı]/g, 'i').toLowerCase();

const matches = (query, ...fields) => {
  const needle = fold(String(query ?? '').trim());
  return fields.some((field) => fold(field).includes(needle));
};

export class StockService {
  constructor(db, waitingList) {
    this.db = db;
    this.waitingList = waitingList;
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

  /** Reads the file and keeps it as an unconfirmed invoice. The stock does not change yet (US-02). */
  previewInvoice(actor, xml) {
    StockService.#requireReceiver(actor);
    const { wholesaler, invoiceNumber, issueDate, lines } = parseInvoice(xml);
    return transaction(this.db, () => {
      this.db.prepare('INSERT INTO wholesalers (name, tax_number) VALUES (?,?) ON CONFLICT (tax_number) DO NOTHING')
        .run(wholesaler.name, wholesaler.taxNumber);
      const { id: wholesalerId } = this.db.prepare('SELECT id FROM wholesalers WHERE tax_number = ?').get(wholesaler.taxNumber);
      this.#assertNotImported(wholesalerId, invoiceNumber);
      const invoiceId = Number(this.db.prepare(`
        INSERT INTO purchase_invoices (wholesaler_id, pharmacy_id, invoice_number, issue_date) VALUES (?,1,?,?)`)
        .run(wholesalerId, invoiceNumber, issueDate).lastInsertRowid);
      const insertLine = this.db.prepare(`
        INSERT INTO invoice_lines (invoice_id, line_number, gtin, product_name, quantity, unit_price_kurus, drug_id)
        VALUES (?,?,?,?,?,?,(SELECT id FROM drugs WHERE gtin = ?))`);
      for (const line of lines) {
        insertLine.run(invoiceId, line.lineNumber, line.gtin, line.productName, line.quantity, line.unitPriceKurus, line.gtin);
      }
      return this.#findInvoice(invoiceId);
    });
  }

  /** Adds every matched line to the stock, all or nothing (US-01). */
  confirmInvoiceImport(actor, previewId) {
    StockService.#requireReceiver(actor);
    return transaction(this.db, () => {
      const invoice = this.#findInvoice(previewId);
      this.#assertNotImported(invoice.wholesalerId, invoice.invoiceNumber);
      const matched = invoice.lines.filter((line) => line.drugId);
      for (const line of matched) this.#addToStock(line.drugId, line.quantity);
      this.db.prepare('UPDATE purchase_invoices SET confirmed = 1 WHERE id = ?').run(previewId);
      return {
        importedLines: matched.length,
        unknownLines: invoice.lines.length - matched.length,
        proposedRequests: this.#countProposed(matched.map((line) => line.drugId)),
      };
    });
  }

  cancelInvoicePreview(actor, previewId) {
    StockService.#requireReceiver(actor);
    const { changes } = this.db.prepare('DELETE FROM purchase_invoices WHERE id = ? AND confirmed = 0').run(previewId);
    if (!changes) throw notFound('Invoice preview not found');
  }

  /** The technician says which drug an unknown GTIN is; its units enter the stock now. */
  matchInvoiceLine(actor, lineId, drugId) {
    StockService.#requireReceiver(actor);
    if (!Number.isInteger(drugId) || !this.db.prepare('SELECT 1 FROM drugs WHERE id = ?').get(drugId)) {
      throw badRequest('Choose a drug from the list');
    }
    return transaction(this.db, () => {
      const line = this.db.prepare(`
        SELECT l.quantity, l.drug_id AS drugId FROM invoice_lines l
        JOIN purchase_invoices i ON i.id = l.invoice_id WHERE l.id = ? AND i.confirmed = 1`).get(lineId);
      if (!line) throw notFound('Invoice line not found');
      if (line.drugId) throw conflict('This line has already been matched');
      this.db.prepare('UPDATE invoice_lines SET drug_id = ? WHERE id = ?').run(drugId, lineId);
      this.#addToStock(drugId, line.quantity);
      return { proposedRequests: this.#countProposed([drugId]) };
    });
  }

  listImportedInvoices() {
    return this.db.prepare('SELECT id FROM purchase_invoices WHERE confirmed = 1 ORDER BY id DESC').all()
      .map(({ id }) => this.#findInvoice(id));
  }

  #findInvoice(id) {
    const invoice = this.db.prepare(`
      SELECT i.id, i.invoice_number AS invoiceNumber, i.issue_date AS issueDate, i.wholesaler_id AS wholesalerId,
             w.name AS wholesalerName, w.tax_number AS taxNumber
      FROM purchase_invoices i JOIN wholesalers w ON w.id = i.wholesaler_id WHERE i.id = ?`).get(id);
    if (!invoice) throw notFound('Invoice preview not found');
    const lines = this.db.prepare(`
      SELECT l.id, l.line_number AS lineNumber, l.gtin, l.product_name AS productName, l.quantity,
             l.unit_price_kurus AS unitPriceKurus, l.drug_id AS drugId, d.brand_name AS brandName
      FROM invoice_lines l LEFT JOIN drugs d ON d.id = l.drug_id WHERE l.invoice_id = ? ORDER BY l.line_number`).all(id);
    return { ...invoice, lines };
  }

  #assertNotImported(wholesalerId, invoiceNumber) {
    if (this.db.prepare('SELECT 1 FROM purchase_invoices WHERE wholesaler_id = ? AND invoice_number = ? AND confirmed = 1')
      .get(wholesalerId, invoiceNumber)) {
      throw conflict(`Invoice ${invoiceNumber} from this wholesaler was already imported (BR-4)`);
    }
  }

  #addToStock(drugId, units) {
    const row = this.listStockItems().find((entry) => entry.drugId === drugId);
    if (!row) throw conflict('This drug has no depot yet');
    const item = new StockItem(row);
    item.increaseStock(units);
    this.db.prepare('UPDATE stock_items SET quantity = ? WHERE id = ?').run(item.quantity, item.id);
  }

  #countProposed(drugIds) {
    return this.waitingList.generateProposals()
      .filter((proposal) => drugIds.includes(proposal.drugId))
      .reduce((sum, proposal) => sum + proposal.proposed.length, 0);
  }

  static #requireReceiver(actor) {
    if (!actor.canReceiveGoods()) throw forbidden('You cannot receive goods');
  }
}
