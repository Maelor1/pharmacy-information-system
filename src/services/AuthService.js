import { randomBytes } from 'node:crypto';
import { Role, StaffAccount, requiredText } from '../domain/models.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../domain/errors.js';

const COLUMNS = `id, username, full_name AS fullName, password_hash AS passwordHash,
  role, active, created_at AS createdAt`;

export class AuthService {
  static SESSION_TIMEOUT_MS = 15 * 60 * 1000;

  constructor(db, now = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  login(username, password) {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM staff_accounts WHERE username = ?`).get(String(username ?? ''));
    const account = row && new StaffAccount(row);
    if (!account?.active || !account.verifyPassword(String(password ?? ''))) {
      throw unauthorized('Invalid credentials or disabled account');
    }
    const token = randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(token, account.id, this.now().getTime());
    return { token, account };
  }

  /** Returns the logged-in account and restarts the 15-minute inactivity window (US-18). */
  validateSession(token) {
    const session = this.db.prepare('SELECT * FROM sessions WHERE token = ?').get(token ?? '');
    if (!session) throw unauthorized('Please log in');
    const now = this.now().getTime();
    const account = this.#find(session.staff_id);
    if (!account.active || now - session.last_activity_at > AuthService.SESSION_TIMEOUT_MS) {
      this.logout(token);
      throw unauthorized('Your session has ended. Please log in again');
    }
    this.db.prepare('UPDATE sessions SET last_activity_at = ? WHERE token = ?').run(now, token);
    return account;
  }

  logout(token) {
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(token ?? '');
  }

  listStaff(actor) {
    AuthService.#requireOwner(actor);
    return this.db.prepare(`SELECT ${COLUMNS} FROM staff_accounts ORDER BY id`).all().map((row) => new StaffAccount(row));
  }

  createStaffAccount(actor, { username, fullName, password, role }) {
    AuthService.#requireOwner(actor);
    username = requiredText(username, 'Username');
    fullName = requiredText(fullName, 'Full name');
    if (typeof password !== 'string' || password.length < 8) {
      throw badRequest('Password must have at least 8 characters');
    }
    if (!Object.values(Role).includes(role)) throw badRequest('Unknown role');
    if (this.db.prepare('SELECT 1 FROM staff_accounts WHERE username = ?').get(username)) {
      throw conflict(`Username "${username}" is already taken`);
    }
    const { lastInsertRowid } = this.db.prepare(
      'INSERT INTO staff_accounts (username, full_name, password_hash, role, created_at) VALUES (?,?,?,?,?)',
    ).run(username, fullName, StaffAccount.hashPassword(password), role, this.now().toISOString());
    return this.#find(lastInsertRowid);
  }

  setStaffAccountActive(actor, staffId, active) {
    AuthService.#requireOwner(actor);
    if (typeof active !== 'boolean') throw badRequest('Active must be true or false');
    if (staffId === actor.id) throw badRequest('You cannot disable your own account');
    this.#find(staffId);
    this.db.prepare('UPDATE staff_accounts SET active = ? WHERE id = ?').run(active ? 1 : 0, staffId);
    return this.#find(staffId);
  }

  #find(id) {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM staff_accounts WHERE id = ?`).get(id);
    if (!row) throw notFound('Staff account not found');
    return new StaffAccount(row);
  }

  static #requireOwner(actor) {
    if (!actor.canManageStaff()) throw forbidden('Only the owner can manage staff accounts');
  }
}
