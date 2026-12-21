/**
 * TradingForge v3 — Mobile WebView UX Enhancer (M-Banking Tables, ColVis, Export, Live Clock)
 */
(function (global) {
  'use strict';

  function startLiveClocks() {
    function tick() {
      const now = new Date();
      const str = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      document.querySelectorAll('[data-live-clock]').forEach((el) => {
        el.textContent = str + ' WIB';
      });
    }
    tick();
    setInterval(tick, 1000);
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportTableCSV(tableId, filename) {
    const tbl = document.getElementById(tableId);
    if (!tbl) return;
    const rows = Array.from(tbl.querySelectorAll('tr')).filter((r) => !r.classList.contains('app-desktop-expand-row'));
    const csv = rows.map((tr) =>
      Array.from(tr.children)
        .filter((c) => c.style.display !== 'none' && !c.classList.contains('hidden'))
        .map((c) => '"' + (c.textContent || '').replace(/\s+/g, ' ').trim().replace(/"/g, '""') + '"')
        .join(',')
    ).join('\n');
    downloadFile(filename || 'tradingforge-export.csv', '\uFEFF' + csv, 'text/csv;charset=utf-8;');
    if (global.TFApp) global.TFApp.toast('Berkas CSV berhasil diunduh.');
  }

  function exportTableExcel(tableId, filename) {
    const tbl = document.getElementById(tableId);
    if (!tbl) return;
    const html = `<html><head><meta charset="utf-8"></head><body>${tbl.outerHTML}</body></html>`;
    downloadFile(filename || 'tradingforge-export.xls', html, 'application/vnd.ms-excel;charset=utf-8;');
    if (global.TFApp) global.TFApp.toast('Berkas Excel (.xls) berhasil diunduh.');
  }

  function copyTableText(tableId) {
    const tbl = document.getElementById(tableId);
    if (!tbl) return;
    const rows = Array.from(tbl.querySelectorAll('tr')).filter((r) => !r.classList.contains('app-desktop-expand-row'));
    const txt = rows.map((tr) =>
      Array.from(tr.children)
        .filter((c) => c.style.display !== 'none' && !c.classList.contains('hidden'))
        .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim())
        .join('\t')
    ).join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => {
        if (global.TFApp) global.TFApp.toast('Data tabel disalin ke clipboard.');
      });
    } else if (global.TFApp) {
      global.TFApp.toast('Salin manual siap digunakan.');
    }
  }

  function openRowDetailModal(title, badgeHtml, items) {
    let modal = document.getElementById('modal-row-detail');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'modal-row-detail';
      modal.className = 'fixed inset-0 z-[70] bg-slate-950/70 backdrop-blur-sm hidden items-center justify-center p-4';
      modal.innerHTML = `
        <div class="tf-modal-panel tf-surface rounded-2xl w-full max-w-xl overflow-hidden flex flex-col max-h-[88dvh]">
          <div class="md:hidden pt-2.5 flex justify-center"><span class="w-10 h-1.5 rounded-full bg-slate-500/40"></span></div>
          <div class="px-5 py-3.5 border-b tf-border flex items-center justify-between gap-2">
            <div class="min-w-0">
              <div id="rdm-title" class="font-heading font-bold text-base truncate"></div>
              <div id="rdm-badge" class="mt-1"></div>
            </div>
            <button type="button" onclick="TFMobile.closeRowDetailModal()" aria-label="Tutup detail" class="w-8 h-8 rounded-full tf-surface-2 flex items-center justify-center cursor-pointer"><i class="bi bi-x-lg text-xs"></i></button>
          </div>
          <div id="rdm-body" class="p-4 sm:p-5 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs"></div>
        </div>
      `;
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeRowDetailModal();
      });
      document.body.appendChild(modal);
    }
    modal.querySelector('#rdm-title').textContent = title;
    modal.querySelector('#rdm-badge').innerHTML = badgeHtml || '';
    modal.querySelector('#rdm-body').innerHTML = items.map((it) => `
      <div class="p-3 rounded-xl tf-surface-2 ${it.full ? 'sm:col-span-2' : ''}">
        <div class="text-[11px] tf-text-muted font-semibold">${global.TFApp.escapeHtml(it.label)}</div>
        <div class="text-xs sm:text-sm font-bold mt-0.5 break-words ${it.tone || ''}">${global.TFApp.escapeHtml(it.value)}</div>
      </div>
    `).join('');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
  }

  function closeRowDetailModal() {
    const m = document.getElementById('modal-row-detail');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
  }

  function toggleColVisMenu(menuId) {
    const m = document.getElementById(menuId);
    if (m) m.classList.toggle('hidden');
  }

  function setTableColumnVisible(tableId, colIdx, visible) {
    const tbl = document.getElementById(tableId);
    if (!tbl) return;
    tbl.querySelectorAll('tr').forEach((tr) => {
      if (tr.classList.contains('app-desktop-expand-row')) return;
      const cell = tr.children[colIdx];
      if (cell) cell.classList.toggle('hidden', !visible);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    startLiveClocks();
  });

  global.TFMobile = {
    exportTableCSV,
    exportTableExcel,
    copyTableText,
    openRowDetailModal,
    closeRowDetailModal,
    toggleColVisMenu,
    setTableColumnVisible
  };
})(window);
