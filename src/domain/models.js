import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { badRequest, conflict } from './errors.js';

export const Role = Object.freeze({ OWNER: 'OWNER', PHARMACIST: 'PHARMACIST', TECHNICIAN: 'TECHNICIAN' });
export const StorageCondition = Object.freeze({
  ROOM_TEMPERATURE: 'ROOM_TEMPERATURE',
  COLD_CHAIN_2_8C: 'COLD_CHAIN_2_8C',
});
export const ProductType = Object.freeze({ MEDICINE: 'MEDICINE', VACCINE: 'VACCINE' });
export const RequestStatus = Object.freeze({
  WAITING: 'WAITING',
  RESERVED: 'RESERVED',
  COLLECTED: 'COLLECTED',
  CANCELLED: 'CANCELLED',
});

export class StaffAccount {
  constructor({ id, username, fullName, passwordHash, role, active, createdAt }) {
    Object.assign(this, { id, username, fullName, passwordHash, role, active: Boolean(active), createdAt });
  }

  static hashPassword(raw) {
    const salt = randomBytes(16);
    return `${salt.toString('hex')}:${scryptSync(raw, salt, 64).toString('hex')}`;
  }

  verifyPassword(raw) {
    const [salt, hash] = this.passwordHash.split(':').map((part) => Buffer.from(part, 'hex'));
    return timingSafeEqual(hash, scryptSync(raw, salt, 64));
  }

  canManageStaff() {
    return this.role === Role.OWNER;
  }

  canManageWaitingList() {
    return this.role === Role.OWNER || this.role === Role.PHARMACIST;
  }

  canReceiveGoods() {
    return Object.values(Role).includes(this.role);
  }

  /** What the browser may see: everything except the password hash. */
  toDTO() {
    const { id, username, fullName, role, active, createdAt } = this;
    return { id, username, fullName, role, active, createdAt };
  }
}

export class StockItem {
  constructor({ id, depotId, drugId, quantity, reservedQuantity, minimumLevel }) {
    Object.assign(this, { id, depotId, drugId, quantity, reservedQuantity, minimumLevel });
  }

  getFreeQuantity() {
    return this.quantity - this.reservedQuantity;
  }

  isLowStock() {
    return this.getFreeQuantity() < this.minimumLevel;
  }

  getStatus() {
    if (this.getFreeQuantity() === 0) return 'OUT_OF_STOCK';
    return this.isLowStock() ? 'LOW' : 'AVAILABLE';
  }

  increaseStock(units) {
    this.quantity += positiveInteger(units, 'Quantity');
  }

  /** Units leave the shop. Reserved units are never handed to someone else (BR-3). */
  removeFree(units) {
    if (positiveInteger(units, 'Quantity') > this.getFreeQuantity()) {
      throw conflict(`Only ${this.getFreeQuantity()} free units in stock (BR-3)`);
    }
    this.quantity -= units;
  }
}

const REQUEST_FIELDS = new Set(['name', 'phoneNumber', 'riskGroup', 'drugId', 'quantity']);

export class Patient {
  /** BR-5: anything beyond name, phone number and risk group is refused, not silently dropped. */
  static assertPrivacyBR5(dto) {
    const extra = Object.keys(dto).filter((key) => !REQUEST_FIELDS.has(key));
    if (extra.length) throw badRequest(`These fields may not be stored (BR-5): ${extra.join(', ')}`);
  }
}

export class Request {
  constructor({ id, drugId, quantity, priority, status, requestDate, ...details }) {
    Object.assign(this, { id, drugId, quantity, priority, status, requestDate, ...details });
  }

  static derivePriority(riskGroup) {
    return riskGroup ? 1 : 2;
  }

  /** BR-1: risk group first, then the earliest request date. The id settles exact ties. */
  static compareByPriorityBR1(a, b) {
    return a.priority - b.priority || Date.parse(a.requestDate) - Date.parse(b.requestDate) || a.id - b.id;
  }
}

/** The requests of one drug that its free stock can serve now (US-09). Proposing reserves nothing. */
export class AllocationProposal {
  constructor(drugId, freeStock, proposed, waiting) {
    Object.assign(this, { drugId, freeStock, proposed, waiting });
  }

  /**
   * Walks the queue in BR-1 order and stops at the first request that cannot be served in full,
   * so nobody is overtaken because they asked for more boxes. A request is served from one depot.
   */
  static forDrug(drugId, requests, stockItems) {
    const free = stockItems.map((item) => item.getFreeQuantity());
    const queue = [...requests].sort(Request.compareByPriorityBR1);
    let served = 0;
    for (const request of queue) {
      const depot = free.findIndex((units) => units >= request.quantity);
      if (depot === -1) break;
      free[depot] -= request.quantity;
      served += 1;
    }
    const total = stockItems.reduce((sum, item) => sum + item.getFreeQuantity(), 0);
    return new AllocationProposal(drugId, total, queue.slice(0, served), queue.slice(served));
  }
}

export function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value < 1) throw badRequest(`${label} must be a whole number of at least 1`);
  return value;
}

export function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`${label} is required`);
  return value.trim();
}
