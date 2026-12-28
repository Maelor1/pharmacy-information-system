const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
class Html { constructor(text) { this.text = text; } }
const render = (value) => {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(render).join('');
  return value === null || value === undefined || value === false ? '' : String(value).replace(/[&<>"']/g, (c) => ESCAPES[c]);
};
/** Template tag: every inserted value is escaped unless it is html`…` itself. */
export const html = (parts, ...values) =>
  new Html(parts.reduce((out, part, i) => out + render(values[i - 1]) + part));

export const show = (element, content) => { element.innerHTML = render(content); };
export const $ = (selector, root = document) => root.querySelector(selector);
export const formatDate = (iso, withTime = true) => new Date(iso).toLocaleString('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric', ...(withTime && { hour: '2-digit', minute: '2-digit' }),
});
export const badge = (text, kind = '') => html`<span class="badge ${kind}">${text}</span>`;
export const typeBadge = (type) => badge(type, type.toLowerCase());
export const riskBadge = (priority) => (priority === 1 ? badge('★ RISK GROUP (P1)', 'bad') : badge('Standard (P2)'));

export function table(headings, rows, emptyText) {
  if (!rows.length) return html`<p class="empty">${emptyText}</p>`;
  return html`<div class="scroll"><table><thead><tr>${headings.map((h) => html`<th>${h}</th>`)}</tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

export async function api(method, path, body) {
  const response = await fetch(`/api/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  document.dispatchEvent(new Event('activity'));
  return result;
}

export function notify(text, isError = false) {
  const element = $('#message');
  element.textContent = text;
  element.classList.toggle('error', isError);
  element.hidden = !text;
}
