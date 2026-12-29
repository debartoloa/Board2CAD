/**
 * Board2CAD — Push All Models to GitHub Modal Component (js/components/pushAllModels.js)
 * Confronta tutti i modelli locali (IndexedDB) con il repository GitHub, mostra quali
 * sono nuovi e quali più recenti (che sovrascriveranno la versione remota), chiede conferma
 * esplicita all'utente e pubblica i modelli selezionati con avanzamento live.
 */

import { githubService } from '../services/githubService.js';
import { storageService } from '../services/storageService.js';

export class PushAllModelsComponent {
  constructor({ modalEl, onOpenSettings, onPushComplete, showToast }) {
    this.modalEl = modalEl;
    this.onOpenSettings = onOpenSettings;
    this.onPushComplete = onPushComplete;
    this.showToast = showToast;

    this.comparisons = [];

    this.repoLabelEl = document.getElementById('pam-repo-label');
    this.statusBannerEl = document.getElementById('pam-status-banner');
    this.resultsWrapEl = document.getElementById('pam-results-wrap');
    this.resultsListEl = document.getElementById('pam-results-list');
    this.overwriteWarningEl = document.getElementById('pam-overwrite-warning');

    this.refreshBtn = document.getElementById('pam-refresh-btn');
    this.confirmPushBtn = document.getElementById('pam-confirm-push-btn');
    this.closeBtn = document.getElementById('close-push-all-btn');
    this.cancelBtn = document.getElementById('pam-cancel-btn');

    this.bindEvents();
  }

  bindEvents() {
    this.closeBtn?.addEventListener('click', () => this.close());
    this.cancelBtn?.addEventListener('click', () => this.close());
    this.modalEl?.addEventListener('click', (e) => {
      if (e.target === this.modalEl) this.close();
    });

    this.refreshBtn?.addEventListener('click', () => this.analyzeModels());
    this.confirmPushBtn?.addEventListener('click', () => this.executePush());
  }

  async open() {
    const s = storageService.getSettings();
    if (!s.ghToken || !s.ghOwner || !s.ghRepo) {
      this.onOpenSettings?.();
      this.showToast?.('Configura GitHub Owner, Repository e Personal Access Token prima di pushare i modelli.', 'warning');
      return;
    }

    if (this.repoLabelEl) {
      this.repoLabelEl.textContent = `${s.ghOwner}/${s.ghRepo} · branch ${s.ghBranch || 'main'}`;
    }
    if (this.modalEl) this.modalEl.hidden = false;
    await this.analyzeModels();
  }

  close() {
    if (this.modalEl) this.modalEl.hidden = true;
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
              ? `<div class="status-banner-actions"><button type="button" class="btn btn-outline btn-xs" data-pam-cfg>⚙️ Apri Config GitHub</button></div>`
              : ''
          }
        </div>
      `;
      this.statusBannerEl.querySelector('[data-pam-cfg]')?.addEventListener('click', () => {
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
    const selected = this.comparisons.filter((c) => c.selected);
    const newerSelected = selected.filter((c) => c.status === 'NEWER');

    if (this.refreshBtn) this.refreshBtn.disabled = Boolean(isBusy);
    if (this.confirmPushBtn) {
      this.confirmPushBtn.disabled = Boolean(isBusy || selected.length === 0);
      if (selected.length === 0) {
        this.confirmPushBtn.textContent = '🚀 Pusha Modelli Selezionati';
      } else if (newerSelected.length > 0) {
        this.confirmPushBtn.textContent = `🚀 Conferma Sovrascrittura & Pusha (${selected.length})`;
      } else {
        this.confirmPushBtn.textContent = `🚀 Pusha ${selected.length} Nuovi Modelli su GitHub`;
      }
    }

    if (this.overwriteWarningEl) {
      if (newerSelected.length > 0) {
        this.overwriteWarningEl.hidden = false;
        this.overwriteWarningEl.innerHTML = `⚠️ <strong>Conferma richiesta:</strong> ${newerSelected.length} modello/i locali sono più recenti di quelli presenti sul repo GitHub (<code>${newerSelected.map((m) => this._esc(m.slug)).join(', ')}</code>) e verranno <strong>sovrascritti</strong> confermando il push.`;
      } else {
        this.overwriteWarningEl.hidden = true;
        this.overwriteWarningEl.innerHTML = '';
      }
    }
  }

  async analyzeModels() {
    this.comparisons = [];
    if (this.resultsWrapEl) this.resultsWrapEl.hidden = true;
    if (this.resultsListEl) this.resultsListEl.innerHTML = '';
    this.updateButtons(true);
    this.setStatus('loading', 'Confronto modelli locali con GitHub in corso...', 'Lettura IndexedDB e models/index.json remoto...');

    try {
      const localModels = await storageService.getLocalModels();
      if (!localModels.length) {
        this.setStatus(
          'success',
          'Nessun modello locale da pushare.',
          'Tutti i modelli nella libreria provengono già dal repository GitHub e non ci sono modifiche locali in IndexedDB.'
        );
        return;
      }

      const comparisons = await githubService.compareLocalModelsWithRemote(localModels, (msg) => {
        this.setStatus('loading', 'Confronto modelli con GitHub...', msg);
      });

      this.comparisons = comparisons;
      this.renderList();

      const newCount = comparisons.filter((c) => c.status === 'NEW').length;
      const newerCount = comparisons.filter((c) => c.status === 'NEWER').length;

      if (newCount === 0 && newerCount === 0) {
        this.setStatus(
          'success',
          'Tutti i modelli locali sono già allineati con GitHub.',
          'Puoi comunque spuntare manualmente un modello per forzarne il push.'
        );
      } else {
        this.setStatus(
          'success',
          `Trovati ${newCount} nuovi modelli e ${newerCount} più recenti da aggiornare.`,
          'Verifica la selezione qui sotto e conferma il push verso GitHub.'
        );
      }
    } catch (err) {
      const msg = err?.message || String(err);
      const needsCfg = /Token|Configura GitHub|HTTP 401|HTTP 403/i.test(msg);
      this.setStatus('error', msg, needsCfg ? 'Verifica il Personal Access Token GitHub in Config.' : '', needsCfg);
    } finally {
      this.updateButtons(false);
    }
  }

  renderList() {
    if (!this.resultsWrapEl || !this.resultsListEl) return;
    this.resultsWrapEl.hidden = false;

    const badgeInfo = (status) => {
      if (status === 'NEW') return { cls: 'sp-badge-new', text: 'NUOVO' };
      if (status === 'NEWER') return { cls: 'sp-badge-mtime', text: 'PIÙ RECENTE' };
      return { cls: 'sp-badge-same', text: 'ALLINEATO' };
    };

    this.resultsListEl.innerHTML = this.comparisons
      .map((c, idx) => {
        const b = badgeInfo(c.status);
        const localTime = c.localUpdatedAt ? new Date(c.localUpdatedAt).toLocaleString('it-IT') : '--';
        return `
          <label class="sp-file-row ${c.status === 'SAME_OR_OLDER' ? 'is-unchanged' : ''}">
            <input type="checkbox" class="js-pam-cb" data-idx="${idx}" ${c.selected ? 'checked' : ''}>
            <div class="sp-file-meta">
              <span class="sp-file-path">${this._esc(c.name)} <small>(models/${this._esc(c.slug)}/)</small></span>
              <span class="sp-file-reason">${this._esc(c.reason)} · Locale: ${this._esc(localTime)}</span>
            </div>
            <span class="sp-badge ${b.cls}">${b.text}</span>
          </label>
        `;
      })
      .join('');

    this.resultsListEl.querySelectorAll('.js-pam-cb').forEach((cb) => {
      cb.addEventListener('change', () => {
        const idx = Number(cb.dataset.idx);
        if (this.comparisons[idx]) {
          this.comparisons[idx].selected = cb.checked;
        }
        this.updateButtons(false);
      });
    });
  }

  async executePush() {
    const selected = this.comparisons.filter((c) => c.selected);
    if (!selected.length) return;

    const overwrites = selected.filter((c) => c.status === 'NEWER' || c.status === 'SAME_OR_OLDER');
    if (overwrites.length > 0) {
      const names = overwrites.map((m) => `• ${m.name} (models/${m.slug}/)`).join('\n');
      const ok = window.confirm(
        `Confermi la sovrascrittura su GitHub di ${overwrites.length} modello/i esistenti?\n\n${names}`
      );
      if (!ok) return;
    }

    this.updateButtons(true);
    this.setStatus('loading', `Preparazione di ${selected.length} modelli per il push...`, 'Caricamento file completi (SCAD, STL, 3MF, PNG, META)...');

    try {
      const fullModels = [];
      for (const item of selected) {
        const full = await storageService.loadFullModel(item.slug, 'local', false);
        fullModels.push(full);
      }

      const pushedSlugs = await githubService.pushMultipleModelsToGitHub(fullModels, (progressMsg) => {
        this.setStatus('loading', 'Push modelli su GitHub in corso...', progressMsg);
      });

      this.setStatus(
        'success',
        `Push completato! ${pushedSlugs.length} modello/i sincronizzati su GitHub.`,
        pushedSlugs.map((s) => `models/${s}/`).join(' · ')
      );
      this.showToast?.(`${pushedSlugs.length} modello/i pushati su GitHub con successo!`, 'success');
      if (this.onPushComplete) await this.onPushComplete();
    } catch (err) {
      const msg = err?.message || String(err);
      const needsCfg = /Token|Configura GitHub|HTTP 401|HTTP 403/i.test(msg);
      this.setStatus('error', `Errore durante il push su GitHub: ${msg}`, '', needsCfg);
      this.showToast?.(`Errore Push All: ${msg}`, 'error');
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
