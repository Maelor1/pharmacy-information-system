import { $, api, badge, formatDate, html, notify, riskBadge, show, table, typeBadge } from './ui.js';
import { openDeliveries, openProposals } from './deliveries.js';

const SESSION_MS = 15 * 60 * 1000;
const STOCK_KINDS = { AVAILABLE: ['AVAILABLE', 'ok'], LOW: ['LOW STOCK', 'warn'], OUT_OF_STOCK: ['OUT OF STOCK', 'bad'] };
const CONDITIONS = { ROOM_TEMPERATURE: ['Room temp. (15–25 °C)', ''], COLD_CHAIN_2_8C: ['Cold chain (2–8 °C)', 'info'] };
const view = $('#view');
let account = null;
let currentTab = null;
let sessionEnd = 0;

const canManageWaitingList = () => account.role !== 'TECHNICIAN';

const TABS = {
  waiting: { title: 'Waiting List', open: openWaitingList },
  deliveries: { title: 'Goods Receipt', open: () => openDeliveries(view, guard, drawTabs) },
  proposals: { title: 'Proposals', open: () => openProposals(view) },
  stock: { title: 'Depots & Stock', open: openStock },
  staff: { title: 'Staff Accounts', open: openStaff, allowed: () => account.role === 'OWNER' },
};

async function openTab(name) {
  currentTab = name;
  notify('');
  await drawTabs();
  await TABS[name].open(view);
}

async function drawTabs() {
  const [requests, proposals] = await Promise.all([api('GET', 'requests'), api('GET', 'proposals')]);
  const counts = { waiting: requests.length, proposals: proposals.reduce((sum, p) => sum + p.proposed.length, 0) };
  show($('#tabs'), Object.entries(TABS).filter(([, tab]) => tab.allowed?.() ?? true).map(([name, tab]) => html`
    <button data-tab="${name}" ${name === currentTab ? html`aria-current="page"` : ''}>${tab.title}
      ${counts[name] ? html`<span class="count">${counts[name]}</span>` : ''}</button>`));
}

// ---------- Waiting list (US-06, US-07, US-08) ----------

async function openWaitingList() {
  const drugs = await api('GET', 'drugs');
  show(view, html`
    <div class="tiles" id="waiting-tiles"></div>
    <div class="${canManageWaitingList() ? 'split' : ''}">
      ${canManageWaitingList() && html`
        <form class="card" id="request-form">
          <div><h2>Record Waiting Patient</h2><small>Only name, phone number and risk group are stored (BR-5).</small></div>
          <label>Patient name <input name="name" autocomplete="off" required></label>
          <label>Phone number <input name="phoneNumber" type="tel" autocomplete="off" required></label>
          <label>Drug or vaccine <input id="drug-search" type="search" placeholder="Brand, ingredient or GTIN" autocomplete="off"></label>
          <label>Matching drugs <select name="drugId" size="4" required></select></label>
          <label>Quantity (boxes) <input name="quantity" type="number" min="1" value="1" required></label>
          <label class="check"><input name="riskGroup" type="checkbox"> <span>Risk group
            <small>65 or over, chronically ill or pregnant</small></span></label>
          <button class="primary">Add to waiting list</button>
        </form>`}
      <div class="card">
        <div class="bar">
          <div><h2>Priority Waiting List</h2><small>Risk group first, then the earliest request (BR-1)</small></div>
          <div class="filters">
            <select id="filter-drug" aria-label="Filter by drug"><option value="">All drugs & vaccines</option>
              ${drugs.map((d) => html`<option value="${d.id}">${d.brandName}</option>`)}</select>
            <select id="filter-status" aria-label="Filter by status">
              ${['WAITING', 'COLLECTED', 'CANCELLED', 'ALL'].map((s) => html`<option>${s}</option>`)}</select>
          </div>
        </div>
        <div id="request-table"></div>
      </div>
    </div>`);
  $('#filter-drug').onchange = $('#filter-status').onchange = guard(drawRequests);
  const form = $('#request-form');
  if (form) {
    const fillDrugs = (list) => show(form.drugId, list.map((d) => html`
      <option value="${d.id}">${d.brandName} (${d.activeIngredient}), free: ${d.freeStock}</option>`));
    fillDrugs(drugs);
    $('#drug-search').oninput = guard(async (event) => {
      const query = event.target.value;
      const found = await api('GET', `drugs?q=${encodeURIComponent(query)}`);
      if (query !== $('#drug-search').value) return; // a newer search is on its way
      fillDrugs(found);
      if (found.length === 1) form.drugId.value = found[0].id;
    });
    form.onsubmit = guard(async (event) => {
      event.preventDefault();
      const saved = await api('POST', 'requests', {
        name: form.name.value, phoneNumber: form.phoneNumber.value, riskGroup: form.riskGroup.checked,
        drugId: Number(form.drugId.value), quantity: Number(form.quantity.value),
      });
      form.reset();
      fillDrugs(drugs);
      await Promise.all([drawRequests(), drawTabs()]);
      notify(`Recorded ${saved.patientName} for ${saved.brandName}: number ${saved.queueRank} in the queue.`);
    });
  }
  await drawRequests();
}

async function drawRequests() {
  const [waiting, rows] = await Promise.all([
    api('GET', 'requests'),
    api('GET', `requests?drugId=${$('#filter-drug').value}&status=${$('#filter-status').value}`),
  ]);
  show($('#waiting-tiles'), [
    ['Waiting requests', waiting.length],
    ['In the risk group', waiting.filter((r) => r.riskGroup).length],
    ['Different drugs requested', new Set(waiting.map((r) => r.drugId)).size],
  ].map(([label, value]) => html`<div class="card"><small>${label}</small><h1>${value}</h1></div>`));
  show($('#request-table'), table(
    ['Queue', 'Priority', 'Patient', 'Requested product', 'Qty', 'Requested at', 'Status', canManageWaitingList() ? 'Action' : ''],
    rows.map((r) => html`<tr class="${r.priority === 1 ? 'risk' : ''}">
      <td>${r.queueRank && html`<span class="rank">${r.queueRank}</span>`}</td><td>${riskBadge(r.priority)}</td>
      <td><b>${r.patientName}</b><small>${r.phoneNumber}</small></td>
      <td><b>${r.brandName}</b> ${typeBadge(r.productType)}<small>${r.activeIngredient} · ${r.strength}</small></td>
      <td>${r.quantity}</td><td>${formatDate(r.requestDate)}</td>
      <td>${badge(r.status, { WAITING: 'info', COLLECTED: 'ok' }[r.status])}</td>
      <td>${canManageWaitingList() && r.status === 'WAITING' && html`<div class="actions">
        <button data-request="${r.id}" data-action="hand-over">Hand over</button>
        <button data-request="${r.id}" data-action="cancel">Cancel</button></div>`}</td></tr>`),
    'Nobody is on this list.'));
}

// ---------- Depots and stock (US-04) ----------

async function openStock() {
  const depots = await api('GET', 'depots');
  let depotId = '';
  show(view, html`
    <div class="bar"><div><h1>Depots & Stock Levels</h1><small>Every drug is kept in one depot with its own storage condition</small></div>
      <div class="filters"><input id="stock-search" type="search" placeholder="GTIN, brand or ingredient" aria-label="Search stock"></div></div>
    <div class="tiles">
      <button class="card" data-depot="" aria-pressed="true"><h3>All depots</h3><small>${depots.length} storage areas</small></button>
      ${depots.map((d) => html`<button class="card" data-depot="${d.id}" aria-pressed="false"><h3>${d.name}</h3>
        ${badge(...CONDITIONS[d.storageCondition])}
        <small>${d.items} products · ${d.freeUnits} free · ${d.low} low or out</small></button>`)}
    </div>
    <div class="card" id="stock-table"></div>`);
  const draw = async () => {
    const items = await api('GET', `stock?depotId=${depotId}&q=${encodeURIComponent($('#stock-search').value)}`);
    show($('#stock-table'), table(
      ['Depot', 'GTIN', 'Product', 'Active ingredient', 'Category', 'Free stock', 'Min. level', 'Status'],
      items.map((i) => html`<tr><td><b>${i.depotName}</b><small>${CONDITIONS[i.storageCondition][0]}</small></td>
        <td class="gtin">${i.gtin}</td><td><b>${i.brandName}</b><small>${i.strength}</small></td><td>${i.activeIngredient}</td>
        <td>${typeBadge(i.productType)}</td><td><b>${i.freeQuantity}</b></td><td>${i.minimumLevel}</td>
        <td>${badge(...STOCK_KINDS[i.stockStatus])}</td></tr>`),
      'No product matches this search.'));
  };
  $('#stock-search').oninput = guard(draw);
  $('.tiles', view).onclick = guard(async (event) => {
    const tile = event.target.closest('[data-depot]');
    if (!tile) return;
    depotId = tile.dataset.depot;
    for (const other of view.querySelectorAll('[data-depot]')) other.setAttribute('aria-pressed', other === tile);
    await draw();
  });
  await draw();
}

// ---------- Staff accounts (US-17) ----------

async function openStaff() {
  const staff = await api('GET', 'staff');
  show(view, html`<div class="split">
    <form class="card" id="staff-form">
      <h2>Create Staff Account</h2>
      <label>Full name <input name="fullName" autocomplete="off" required></label>
      <label>Username <input name="username" autocomplete="off" required></label>
      <label>Initial password <input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
      <label>Role <select name="role"><option value="PHARMACIST">Pharmacist</option>
        <option value="TECHNICIAN">Technician</option><option value="OWNER">Owner</option></select></label>
      <button class="primary">Create account</button>
    </form>
    <div class="card"><div class="bar"><h2>Pharmacy Staff</h2></div>
      ${table(['Full name', 'Username', 'Role', 'Status', 'Created', 'Action'], staff.map((s) => html`<tr>
        <td><b>${s.fullName}</b></td><td>${s.username}</td><td>${badge(s.role, 'info')}</td>
        <td>${s.active ? badge('Active', 'ok') : badge('Disabled', 'bad')}</td><td>${formatDate(s.createdAt)}</td>
        <td>${s.id === account.id ? html`<small>You</small>`
          : html`<button data-staff="${s.id}" data-active="${!s.active}">${s.active ? 'Disable' : 'Enable'}</button>`}</td></tr>`))}
    </div></div>`);
  const form = $('#staff-form');
  form.onsubmit = guard(async (event) => {
    event.preventDefault();
    const created = await api('POST', 'staff', Object.fromEntries(new FormData(form)));
    await openStaff();
    notify(`Created the account "${created.username}" for ${created.fullName}.`);
  });
}

// ---------- Shell: login, session and shared clicks ----------

/** Wraps an event handler so that every failure reaches the user. */
function guard(handler) {
  return async (event) => {
    try {
      await handler(event);
    } catch (error) {
      if (error.status === 401) return showLogin(error.message);
      notify(error.message, true);
      scrollTo({ top: 0 });
    }
  };
}

document.addEventListener('click', guard(async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const { tab, request, action, staff, active } = button.dataset;
  if (tab) await openTab(tab);
  if (request) {
    await api('POST', `requests/${request}/${action}`);
    await Promise.all([drawRequests(), drawTabs()]);
    notify(action === 'cancel' ? 'The request was cancelled.' : 'Handed over. The stock was updated.');
  }
  if (staff) {
    await api('PATCH', `staff/${staff}`, { active: active === 'true' });
    await openStaff();
  }
}));

document.addEventListener('activity', () => { sessionEnd = Date.now() + SESSION_MS; });
setInterval(() => {
  if (!account) return;
  const seconds = Math.max(0, Math.ceil((sessionEnd - Date.now()) / 1000));
  $('#session-timer').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  if (seconds === 0) showLogin('Your session has ended. Please log in again');
}, 500);

function showLogin(message = '') {
  account = null;
  $('#app').hidden = true;
  $('#login').hidden = false;
  const element = $('#login .message');
  element.textContent = message;
  element.hidden = !message;
}

async function showApp() {
  const session = await api('GET', 'session');
  account = session.account;
  $('#pharmacy-name').textContent = session.pharmacy.name;
  $('#pharmacy-info').textContent = `${session.pharmacy.district} · License ${session.pharmacy.licenseNumber}`;
  $('#user-name').textContent = account.fullName;
  show($('#user-role'), badge(account.role, 'info'));
  $('#login').hidden = true;
  $('#app').hidden = false;
  await openTab('waiting');
}

$('#login-form').onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  try {
    await api('POST', 'login', { username: form.username.value, password: form.password.value });
    form.reset();
    await showApp();
  } catch (error) {
    showLogin(error.message);
  }
};
$('#logout').onclick = async () => {
  await api('POST', 'logout');
  showLogin();
};

showApp().catch((error) => showLogin(error.status === 401 ? '' : error.message));
