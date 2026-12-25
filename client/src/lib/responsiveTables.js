// Automatically syncs <thead> column names to tbody <td data-label="..."> attributes
// and adds accessible scroll-region attributes to every .table-wrap across Bank, Staff, and UPI.
function labelTable(table) {
  const headerCells = table.querySelectorAll('thead tr th');
  if (!headerCells.length) return;
  const labels = Array.from(headerCells, (th) => th.textContent.replace(/\s+/g, ' ').trim());

  const rows = table.querySelectorAll('tbody tr');
  for (const tr of rows) {
    const cells = tr.querySelectorAll('td');
    let colIdx = 0;
    for (const td of cells) {
      const span = Number(td.getAttribute('colspan')) || 1;
      if (span > 1) {
        td.setAttribute('data-colspan', 'true');
        td.removeAttribute('data-label');
      } else {
        const label = labels[colIdx] || '';
        if (label && td.getAttribute('data-label') !== label) {
          td.setAttribute('data-label', label);
        }
        const isEmpty = td.textContent.trim() === '' && td.children.length === 0;
        if (isEmpty) td.setAttribute('data-empty', 'true');
        else td.removeAttribute('data-empty');
      }
      colIdx += span;
    }
  }
}

function enhanceTableWraps(root = document) {
  const wraps = root.querySelectorAll?.('.table-wrap') || [];
  for (const wrap of wraps) {
    if (!wrap.hasAttribute('tabindex')) wrap.setAttribute('tabindex', '0');
    if (!wrap.hasAttribute('role')) wrap.setAttribute('role', 'region');
    if (!wrap.hasAttribute('aria-label')) {
      const card = wrap.closest('section, .ops-detail, .statement-inner');
      const heading = card?.querySelector('h2, h3, h4')?.textContent?.trim();
      wrap.setAttribute('aria-label', heading || 'Data table');
    }
    const tables = wrap.querySelectorAll('table');
    for (const table of tables) labelTable(table);
  }
}

export function initResponsiveTables() {
  if (typeof window === 'undefined' || typeof MutationObserver === 'undefined') return;
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      enhanceTableWraps(document);
    });
  };
  enhanceTableWraps(document);
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
}
