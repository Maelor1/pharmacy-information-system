import { $, api, badge, formatDate, html, notify, riskBadge, show, table } from './ui.js';

const money = (kurus) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'TRY', currencyDisplay: 'code' }).format(kurus / 100);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const proposalsText = (count) => (count
  ? `${plural(count, 'waiting request')} can be served now. See the Proposals tab.`
  : 'No waiting request can be served with it.');

// ---------- Deliveries (US-01, US-02) ----------

export async function openDeliveries(view, guard, refreshTabs) {
  show(view, html`<div class="stack">
    <div class="card"><div class="bar">
      <div><h1>Goods Receipt</h1><small>Upload the wholesaler's e-invoice (XML). Nothing is saved until you confirm.</small></div>
      <label>e-Invoice file <input id="invoice-file" type="file" accept=".xml,text/xml"></label></div></div>
    <div class="card" id="preview" hidden></div>
    <div class="card"><div class="bar"><h2>Imported invoices</h2></div><div id="invoices"></div></div></div>`);

  const drawInvoices = async () => {
    const [invoices, drugs] = await Promise.all([api('GET', 'invoices'), api('GET', 'drugs')]);
    show($('#invoices'), table(['Invoice', 'Wholesaler', 'Issue date', 'Lines in stock', 'Lines to match by hand'],
      invoices.map((invoice) => {
        const unknown = invoice.lines.filter((line) => !line.drugId);
        return html`<tr><td><b>${invoice.invoiceNumber}</b></td><td>${invoice.wholesalerName}</td>
          <td>${formatDate(invoice.issueDate, false)}</td><td>${invoice.lines.length - unknown.length} of ${invoice.lines.length}</td>
          <td>${unknown.length ? unknown.map((line) => html`<form class="actions" data-line="${line.id}">
            <span>${line.productName} (${line.quantity})<small class="gtin">${line.gtin || 'no GTIN'}</small></span>
            <select name="drugId" aria-label="Drug for ${line.productName}" required><option value="">Choose the drug…</option>
              ${drugs.map((drug) => html`<option value="${drug.id}">${drug.brandName}</option>`)}</select>
            <button>Match</button></form>`) : badge('None', 'ok')}</td></tr>`;
      }), 'No invoice has been imported yet.'));
  };

  $('#invoices').onsubmit = guard(async (event) => {
    event.preventDefault();
    const form = event.target;
    const { proposedRequests } = await api('POST', `invoice-lines/${form.dataset.line}/match`, { drugId: Number(form.drugId.value) });
    await Promise.all([drawInvoices(), refreshTabs()]);
    notify(`The line was matched and added to stock. ${proposalsText(proposedRequests)}`);
  });

  const fileInput = $('#invoice-file');
  const panel = $('#preview');
  fileInput.onchange = guard(async () => {
    const [file] = fileInput.files;
    if (!file) return;
    fileInput.value = ''; // so the same file can be chosen again
    notify('');
    panel.hidden = true;
    const preview = await api('POST', 'invoices/preview', { xml: await file.text() });
    drawPreview(preview);
  });

  const drawPreview = (preview) => {
    const unknown = preview.lines.filter((line) => !line.drugId).length;
    show(panel, html`<div class="bar"><div><h2>Check invoice ${preview.invoiceNumber}</h2>
        <small>${preview.wholesalerName} · tax no. ${preview.taxNumber} · ${formatDate(preview.issueDate, false)}</small></div>
        <div class="actions"><button id="cancel-import">Cancel</button><button id="confirm-import" class="primary">Confirm import</button></div></div>
      ${table(['Line', 'Product on the invoice', 'GTIN', 'Quantity', 'Unit price', 'Goes to'], preview.lines.map((line) => html`<tr>
        <td>${line.lineNumber}</td><td><b>${line.productName}</b></td><td class="gtin">${line.gtin || 'none'}</td>
        <td>${line.quantity}</td><td>${money(line.unitPriceKurus)}</td>
        <td>${line.drugId ? badge(line.brandName, 'ok') : badge('Unknown GTIN: match after import', 'warn')}</td></tr>`))}
      ${unknown > 0 && html`<p class="muted">The other lines are imported normally.</p>`}`);
    panel.hidden = false;
    $('#cancel-import').onclick = guard(async () => {
      await api('DELETE', `invoices/${preview.id}`);
      panel.hidden = true;
      notify('The import was cancelled. The stock did not change.');
    });
    $('#confirm-import').onclick = guard(async (event) => {
      event.target.disabled = true;
      try {
        const result = await api('POST', `invoices/${preview.id}/confirm`);
        panel.hidden = true;
        await Promise.all([drawInvoices(), refreshTabs()]);
        notify(`Invoice ${preview.invoiceNumber}: ${plural(result.importedLines, 'line')} added to stock`
          + `${result.unknownLines ? `, ${result.unknownLines} to match by hand` : ''}. ${proposalsText(result.proposedRequests)}`);
      } finally {
        event.target.disabled = false;
      }
    });
  };

  await drawInvoices();
}

// ---------- Proposals (US-09) ----------

export async function openProposals(view) {
  const proposals = await api('GET', 'proposals');
  proposals.sort((a, b) => b.proposed.length - a.proposed.length);
  const row = (request, served) => html`<tr class="${request.priority === 1 ? 'risk' : ''}">
    <td><span class="rank">${request.queueRank}</span></td><td>${riskBadge(request.priority)}</td>
    <td><b>${request.patientName}</b><small>${request.phoneNumber}</small></td><td>${request.quantity}</td>
    <td>${formatDate(request.requestDate)}</td><td>${served ? badge('Serve now', 'ok') : badge('Keeps waiting')}</td></tr>`;
  show(view, html`<div class="stack">
    <div><h1>Who can be served now?</h1>
      <small>Risk group first, then the earliest request (BR-1), and never more than the free stock (BR-3). Nothing is reserved by this list.</small></div>
    ${proposals.length ? proposals.map(({ freeStock, proposed, waiting }) => html`<div class="card">
      <div class="bar"><div><h2>${(proposed[0] ?? waiting[0]).brandName}</h2>
        <small>${freeStock} free in stock · ${plural(proposed.length + waiting.length, 'waiting request')}</small></div>
        ${proposed.length ? badge(`${proposed.length} can be served`, 'ok') : badge('Not enough stock', 'warn')}</div>
      ${table(['Queue', 'Priority', 'Patient', 'Qty', 'Requested at', 'Proposal'],
        [...proposed.map((request) => row(request, true)), ...waiting.map((request) => row(request, false))])}</div>`)
      : html`<p class="card empty">Nobody is waiting for a drug.</p>`}</div>`);
}
