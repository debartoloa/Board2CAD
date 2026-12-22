/**
 * Board2CAD — Smart Push CAD GUI Component (js/components/smartPush.js)
 * Permette di selezionare una cartella o file CAD/3D locali direttamente dalla GUI,
 * confrontarli con GitHub (Dry Run: NEW / MODIFIED / NEWER_MTIME / UNCHANGED),
 * ed eseguire il push selettivo solo dei file selezionati senza usare terminale o prompt.
 */

import { githubService } from '../services/githubService.js';
import { storageService } from '../services/storageService.js';

export class SmartPushComponent {
  constructor({ modalEl, onOpenSettings, showToast }) {
    this.modalEl = modalEl;
    this.onOpenSettings = onOpenSettings;
    this.showToast = showToast;

    this.localItems = []; // [{ file, relName }]
    this.analysisResults = []; // output of githubService.analyzeSmartPushFiles

    this.targetInput = document.getElementById('sp-target-dir');
    this.folderInput = document.getElementById('sp-folder-input');
    this.filesInput = document.getElementById('sp-files-input');
    this.localInfoEl = document.getElementById('sp-local-info');
    this.statusBannerEl = document.getElementById('sp-status-banner');
    this.resultsWrapEl = document.getElementById('sp-results-wrap');
    this.resultsListEl = document.getElementById('sp-results-list');
    this.repoLabelEl = document.getElementById('sp-repo-label');

    this.dryRunBtn = document.getElementById('sp-dry-run-btn');
    this.pushBtn = document.getElementById('sp-push-btn');
    this.closeBtn = document.getElementById('close-smart-push-btn');
    this.cancelBtn = document.getElementById('sp-cancel-btn');

    this.bindEvents();
  }

  bindEvents() {
    this.closeBtn?.addEventListener('click', () => this.close());
    this.cancelBtn?.addEventListener('click', () => this.close());

    this.modalEl?.addEventListener('click', (e) => {
      if (e.target === this.modalEl) this.close();
    });

    document.querySelectorAll('[data-sp-preset]').forEach((chip) => {
      chip.addEventListener('click', () => {
        if (this.targetInput) this.targetInput.value = chip.dataset.spPreset;
      });
    });

    this.folderInput?.addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      this.setLocalFiles(files, true);
      this.folderInput.value = '';
    });

    this.filesInput?.addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      this.setLocalFiles(files, false);
      this.filesInput.value = '';
    });

    this.dryRunBtn?.addEventListener('click', () => this.runDryRun());
    this.pushBtn?.addEventListener('click', () => this.runPush());
  }

  open() {
    const s = storageService.getSettings();
    if (this.repoLabelEl) {
      const hasToken = Boolean(s.ghToken);
      this.repoLabelEl.textContent = hasToken
        ? `${s.ghOwner || 'debartoloa'}/${s.ghRepo || 'Board2CAD'} · branch ${s.ghBranch || 'main'}`
        : `⚠️ Token GitHub non configurato — apri Config`;
    }
    this.setStatus('idle');
    this.updateButtons(false);
    if (this.modalEl) this.modalEl.hidden = false;
  }

  close() {
    if (this.modalEl) this.modalEl.hidden = true;
  }

  setLocalFiles(files, fromDirectory) {
    if (!files.length) return;
    this.localItems = files.map((file) => {
      let relName = file.name;
      if (fromDirectory && file.webkitRelativePath) {
        const parts = file.webkitRelativePath.split('/');
        relName = parts.length > 1 ? parts.slice(1).join('/') : file.name;
      }
      return { file, relName };
    });

    this.analysisResults = [];
    if (this.resultsWrapEl) this.resultsWrapEl.hidden = true;
    if (this.resultsListEl) this.resultsListEl.innerHTML = '';

    const totalKb = Math.round(
      this.localItems.reduce((acc, it) => acc + (it.file.size || 0), 0) / 1024
    );
    if (this.localInfoEl) {
      this.localInfoEl.hidden = false;
      this.localInfoEl.textContent = `${this.localItems.length} file locali caricati (${totalKb.toLocaleString('it-IT')} KB). Premi "Verifica Differenze (Dry Run)" per confrontarli con GitHub.`;
    }

    this.setStatus('idle');
    this.updateButtons(false);
  }

  setStatus(state, message = '', detail = '', showConfigBtn = false) {
    if (!this.statusBannerEl) return;
    if (state === 'idle') {
      this.statusBannerEl.hidden = true;
      this.statusBannerEl.className = 'wizard-status-banner';
      this.statusBannerEl.innerHTML = '';
      return;
    }

    this.statusBannerEl.hidden = false;
    this.statusBannerEl.className = `wizard-status-banner is-${state}`;
    const safeMsg = this._esc(message);
    const safeDetail = detail ? `<p class="status-banner-detail">${this._esc(detail)}</p>` : '';

    if (state === 'loading') {
      this.statusBannerEl.innerHTML = `
        <div class="wizard-spinner" aria-hidden="true"></div>
        <div class="status-banner-body"><strong>${safeMsg}</strong>${safeDetail}</div>
      `;
    } else if (state === 'error') {
      this.statusBannerEl.innerHTML = `
        <div class="status-banner-body">
          <strong>❌ ${safeMsg}</strong>${safeDetail}
          ${
            showConfigBtn
              ? `<div class="status-banner-actions"><button type="button" class="btn btn-outline btn-xs" data-sp-open-cfg>⚙️ Apri Config GitHub</button></div>`
              : ''
          }
        </div>
      `;
      this.statusBannerEl.querySelector('[data-sp-open-cfg]')?.addEventListener('click', () => {
        this.close();
        this.onOpenSettings?.();
      });
    } else {
      this.statusBannerEl.innerHTML = `
        <div class="status-banner-body"><strong>✅ ${safeMsg}</strong>${safeDetail}</div>
      `;
    }
  }

  updateButtons(isBusy) {
    const hasLocal = this.localItems.length > 0;
    const selectedCount = this.getSelectedItems().length;
    if (this.dryRunBtn) this.dryRunBtn.disabled = Boolean(isBusy || !hasLocal);
    if (this.pushBtn) {
      this.pushBtn.disabled = Boolean(isBusy || selectedCount === 0);
      this.pushBtn.textContent = selectedCount > 0
        ? `🚀 Push ${selectedCount} File su GitHub`
        : '🚀 Push File Selezionati su GitHub';
    }
  }

  async runDryRun() {
    if (!this.localItems.length) return;
    const targetDir = (this.targetInput?.value || 'cad/starfinder-enclosure').trim();

    this.updateButtons(true);
    this.setStatus('loading', 'Verifica file rispetto a GitHub in corso...', `Cartella target: ${targetDir}`);

    try {
      const results = await githubService.analyzeSmartPushFiles(
        this.localItems,
        targetDir,
        (progressMsg) => this.setStatus('loading', 'Verifica differenze in corso...', progressMsg)
      );

      this.analysisResults = results;
      this.renderResults();

      const changedCount = results.filter((r) => r.status !== 'UNCHANGED').length;
      if (changedCount === 0) {
        this.setStatus(
          'success',
          'Tutti i file risultano già allineati con GitHub.',
          'Nessun file nuovo o più recente trovato in questa selezione.'
        );
      } else {
        this.setStatus(
          'success',
          `Analisi completata: ${changedCount} file da pushare su ${results.length}.`,
          'Controlla l\'elenco qui sotto (puoi spuntare/deselezionare i singoli file) e premi Push.'
        );
      }
    } catch (err) {
      const msg = err?.message || String(err);
      const needsCfg = /Token|Configura GitHub|HTTP 401|HTTP 403/i.test(msg);
      this.setStatus('error', msg, needsCfg ? 'Verifica il Personal Access Token (permesso contents:write) in Config.' : '', needsCfg);
    } finally {
      this.updateButtons(false);
    }
  }

  renderResults() {
    if (!this.resultsWrapEl || !this.resultsListEl) return;
    this.resultsWrapEl.hidden = false;

    const badgeClass = (status) => {
      if (status === 'NEW') return 'sp-badge-new';
      if (status === 'MODIFIED') return 'sp-badge-mod';
      if (status === 'NEWER_MTIME') return 'sp-badge-mtime';
      return 'sp-badge-same';
    };

    this.resultsListEl.innerHTML = this.analysisResults
      .map(
        (r, idx) => `
        <label class="sp-file-row ${r.status === 'UNCHANGED' ? 'is-unchanged' : ''}">
          <input type="checkbox" class="js-sp-cb" data-idx="${idx}" ${r.selected ? 'checked' : ''}>
          <div class="sp-file-meta">
            <span class="sp-file-path">${this._esc(r.remotePath)}</span>
            <span class="sp-file-reason">${this._esc(r.reason)} · ${(r.size / 1024).toFixed(1)} KB</span>
          </div>
          <span class="sp-badge ${badgeClass(r.status)}">${this._esc(r.status)}</span>
        </label>
      `
      )
      .join('');

    this.resultsListEl.querySelectorAll('.js-sp-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.idx);
        if (this.analysisResults[idx]) {
          this.analysisResults[idx].selected = cb.checked;
        }
        this.updateButtons(false);
      });
    });
  }

  getSelectedItems() {
    return this.analysisResults.filter((r) => r.selected);
  }

  async runPush() {
    const selected = this.getSelectedItems();
    if (!selected.length) return;
    const targetDir = (this.targetInput?.value || 'cad/starfinder-enclosure').trim();

    this.updateButtons(true);
    this.setStatus('loading', `Push di ${selected.length} file su GitHub in corso...`, `Cartella: ${targetDir}`);

    try {
      const pushed = await githubService.pushSmartFiles(
        selected,
        targetDir,
        (progressMsg) => this.setStatus('loading', 'Upload file CAD su GitHub...', progressMsg)
      );

      this.setStatus(
        'success',
        `Smart Push completato! ${pushed.length} file pubblicati su GitHub.`,
        pushed.join(' · ')
      );
      this.showToast?.(`Smart Push CAD completato (${pushed.length} file inviati)!`, 'success');
    } catch (err) {
      const msg = err?.message || String(err);
      const needsCfg = /Token|Configura GitHub|HTTP 401|HTTP 403/i.test(msg);
      this.setStatus('error', msg, '', needsCfg);
      this.showToast?.(msg, 'error');
    } finally {
      this.updateButtons(false);
    }
  }

  _esc(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
