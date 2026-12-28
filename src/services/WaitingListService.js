import { AllocationProposal, Patient, Request, RequestStatus, StockItem, positiveInteger, requiredText } from '../domain/models.js';
import { transaction } from '../db/database.js';
import { badRequest, conflict, forbidden, notFound } from '../domain/errors.js';

const SELECT_REQUEST = `
  SELECT r.id, r.drug_id AS drugId, r.quantity, r.priority, r.status, r.request_date AS requestDate,
         p.name AS patientName, p.phone_number AS phoneNumber, p.risk_group AS riskGroup,
         d.brand_name AS brandName, d.active_ingredient AS activeIngredient, d.strength,
         d.product_type AS productType
  FROM requests r JOIN patients p ON p.id = r.patient_id JOIN drugs d ON d.id = r.drug_id`;

const toRequest = (row) => new Request({ ...row, riskGroup: Boolean(row.riskGroup) });

export class WaitingListService {
  constructor(db, now = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  recordWaitingRequest(actor, dto) {
    this.#requirePharmacist(actor);
    Patient.assertPrivacyBR5(dto);
    const name = requiredText(dto.name, 'Patient name');
    const phone = requiredText(dto.phoneNumber, 'Phone number');
    if (!/^\+?[\d\s()-]{7,20}$/.test(phone)) throw badRequest('Phone number is not valid');
    if (typeof dto.riskGroup !== 'boolean') throw badRequest('Risk group must be yes or no');
    const quantity = positiveInteger(dto.quantity, 'Quantity');
    if (!Number.isInteger(dto.drugId) || !this.db.prepare('SELECT 1 FROM drugs WHERE id = ?').get(dto.drugId)) {
      throw badRequest('Choose a drug from the list');
    }
    return transaction(this.db, () => {
      const patientId = this.db.prepare('INSERT INTO patients (name, phone_number, risk_group) VALUES (?,?,?)')
        .run(name, phone, dto.riskGroup ? 1 : 0).lastInsertRowid;
      const requestId = this.db.prepare(`
        INSERT INTO requests (patient_id, drug_id, quantity, priority, status, request_date) VALUES (?,?,?,?,?,?)`)
        .run(patientId, dto.drugId, quantity, Request.derivePriority(dto.riskGroup), RequestStatus.WAITING,
          this.now().toISOString()).lastInsertRowid;
      return this.listWaitingRequests(dto.drugId).find((request) => request.id === Number(requestId));
    });
  }

  /** Ordered by BR-1. queueRank is the position among the waiting requests for the same drug. */
  listWaitingRequests(drugId = null, status = RequestStatus.WAITING) {
    const requests = this.db.prepare(`${SELECT_REQUEST}
      WHERE (?1 IS NULL OR r.drug_id = ?1) AND (?2 = 'ALL' OR r.status = ?2)`).all(drugId, status)
      .map(toRequest).sort(Request.compareByPriorityBR1);
    const ranks = new Map();
    for (const request of requests) {
      if (request.status !== RequestStatus.WAITING) continue;
      request.queueRank = (ranks.get(request.drugId) ?? 0) + 1;
      ranks.set(request.drugId, request.queueRank);
    }
    return requests;
  }

  /** One proposal per drug that has waiting requests. It is worked out fresh each time, so it is never outdated. */
  generateProposals() {
    const requests = this.listWaitingRequests();
    return [...new Set(requests.map((request) => request.drugId))].map((drugId) => AllocationProposal.forDrug(
      drugId, requests.filter((request) => request.drugId === drugId), this.#stockItemsOf(drugId)));
  }

  /** The patient is at the counter and takes the units straight from free stock. */
  handOver(actor, requestId) {
    this.#requirePharmacist(actor);
    return transaction(this.db, () => {
      const request = this.#findWaiting(requestId);
      const item = this.#stockItemsOf(request.drugId).find((entry) => entry.getFreeQuantity() >= request.quantity);
      if (!item) throw conflict(`There are not enough free units of ${request.brandName} to hand over (BR-3)`);
      item.removeFree(request.quantity);
      this.db.prepare('UPDATE stock_items SET quantity = ? WHERE id = ?').run(item.quantity, item.id);
      this.#setStatus(requestId, RequestStatus.COLLECTED);
    });
  }

  cancelRequest(actor, requestId) {
    this.#requirePharmacist(actor);
    this.#findWaiting(requestId);
    this.#setStatus(requestId, RequestStatus.CANCELLED);
  }

  #setStatus(requestId, status) {
    this.db.prepare('UPDATE requests SET status = ? WHERE id = ?').run(status, requestId);
  }

  #findWaiting(requestId) {
    const row = this.db.prepare(`${SELECT_REQUEST} WHERE r.id = ?`).get(requestId);
    if (!row) throw notFound('Request not found');
    if (row.status !== RequestStatus.WAITING) throw conflict('This request is already closed');
    return toRequest(row);
  }

  #stockItemsOf(drugId) {
    return this.db.prepare(`
      SELECT id, depot_id AS depotId, drug_id AS drugId, quantity, reserved_quantity AS reservedQuantity,
             minimum_level AS minimumLevel FROM stock_items WHERE drug_id = ? ORDER BY id`).all(drugId)
      .map((row) => new StockItem(row));
  }

  #requirePharmacist(actor) {
    if (!actor.canManageWaitingList()) throw forbidden('Only a pharmacist or the owner can do this');
  }
}
