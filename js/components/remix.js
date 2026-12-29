/**
 * Board2CAD — Mesh-to-CAD / Remix Component (js/components/remix.js)
 * Handles STL (ASCII/Binary) & 3MF upload, geometric feature & hole extraction,
 * ISO 10303-21 STEP AP214 B-Rep export, AI Parametric OpenSCAD reconstruction,
 * WASM compilation, and side-by-side 3D comparison (Original vs Remix).
 */

import { meshParserService } from '../services/meshParserService.js';
import { geometryFeatureExtractor } from '../services/geometryFeatureExtractor.js';
import { stepBrepExporter } from '../services/stepBrepExporter.js';
import { scadRemixPromptBuilder } from '../services/scadRemixPromptBuilder.js';
import { aiService, AI_PROVIDERS_CONFIG } from '../services/aiService.js';
import { storageService } from '../services/storageService.js';
import { Viewer3D } from './viewer3d.js';

const ORGANIC_TRIANGLE_THRESHOLD = 15000;

export class RemixComponent {
  constructor({
    compileScadWithWorker,
    onOpenInStudio,
    onOpenSettings,
    downloadBlob,
    showToast
  }) {
    this.compileScadWithWorker = compileScadWithWorker;
    this.onOpenInStudio = onOpenInStudio;
    this.onOpenSettings = onOpenSettings;
    this.downloadBlob = downloadBlob || ((blob, filename) => storageService.triggerBlobDownload(blob, filename));
    this.showToast = showToast;

    this.parsedMesh = null;
    this.features = null;
    this.projectionImages = [];
    this.lastStepResult = null;
    this.lastRemixResult = null; // { scad, stlBuffer, threemfBuffer, viewerParts, metrics, meta }
    this.viewersInitialized = false;

    this.origViewer = null;
    this.remixViewer = null;

    // DOM Elements
    this.stepperItems = document.querySelectorAll('#remix-stepper .step-item');
    this.statusBannerEl = document.getElementById('remix-status-banner');
    this.diagnosticsBoxEl = document.getElementById('remix-diagnostics-box');

    this.dropzoneEl = document.getElementById('remix-dropzone');
    this.fileInputEl = document.getElementById('remix-file-input');
    this.summaryGridEl = document.getElementById('remix-summary-grid');
    this.projectionsGridEl = document.getElementById('remix-projections-grid');
    this.constraintsListEl = document.getElementById('remix-constraints-list');

    this.exportStepBtn = document.getElementById('remix-export-step-btn');
    this.stepStatsEl = document.getElementById('remix-step-stats');

    this.instructionsInputEl = document.getElementById('remix-instructions-input');
    this.generateScadBtn = document.getElementById('remix-generate-scad-btn');
    this.copyPromptBtn = document.getElementById('remix-copy-prompt-btn');
    this.scadPreviewEl = document.getElementById('remix-scad-preview');
    this.outputActionsEl = document.getElementById('remix-output-actions');

    this.dlScadBtn = document.getElementById('remix-dl-scad-btn');
    this.dlStlBtn = document.getElementById('remix-dl-stl-btn');
    this.dl3mfBtn = document.getElementById('remix-dl-3mf-btn');
    this.openStudioBtn = document.getElementById('remix-open-studio-btn');
    this.resetBtn = document.getElementById('remix-reset-btn');

    this.defaultLabels = {
      step: this.exportStepBtn?.querySelector('span')?.textContent || '📐 Esporta .STEP (AP214 B-Rep)',
      scad: this.generateScadBtn?.querySelector('span')?.textContent || '⚡ Genera & Compila Remix .SCAD'
    };

    this.bindEvents();
  }

  bindEvents() {
    if (this.fileInputEl) {
      this.fileInputEl.addEventListener('change', (e) => {
        const file = e.target.files?.[0];
        if (file) this.handleMeshFile(file);
        this.fileInputEl.value = '';
      });
    }

    if (this.dropzoneEl) {
      ['dragenter', 'dragover'].forEach((evt) => {
        this.dropzoneEl.addEventListener(evt, (e) => {
          e.preventDefault();
          this.dropzoneEl.classList.add('dragover');
        });
      });
      ['dragleave', 'drop'].forEach((evt) => {
        this.dropzoneEl.addEventListener(evt, (e) => {
          e.preventDefault();
          this.dropzoneEl.classList.remove('dragover');
        });
      });
      this.dropzoneEl.addEventListener('drop', (e) => {
        const file = e.dataTransfer?.files?.[0];
        if (file) this.handleMeshFile(file);
      });
    }

    this.exportStepBtn?.addEventListener('click', () => this.runStepExport());
    this.generateScadBtn?.addEventListener('click', () => this.runAiScadRemix());
    this.copyPromptBtn?.addEventListener('click', () => this.copyPromptForExternalAI());
    this.resetBtn?.addEventListener('click', () => this.reset());

    this.dlScadBtn?.addEventListener('click', () => {
      if (!this.lastRemixResult?.scad) return;
      const base = this._getBaseName();
      this.downloadBlob(new Blob([this.lastRemixResult.scad], { type: 'text/plain;charset=utf-8' }), `${base}_remix.scad`);
    });

    this.dlStlBtn?.addEventListener('click', () => {
      if (!this.lastRemixResult?.stlBuffer) return;
      const base = this._getBaseName();
      this.downloadBlob(new Blob([this.lastRemixResult.stlBuffer], { type: 'model/stl' }), `${base}_remix.stl`);
    });

    this.dl3mfBtn?.addEventListener('click', () => {
      if (!this.lastRemixResult?.threemfBuffer) return;
      const base = this._getBaseName();
      this.downloadBlob(new Blob([this.lastRemixResult.threemfBuffer], { type: 'model/3mf' }), `${base}_remix.3mf`);
    });

    this.openStudioBtn?.addEventListener('click', () => {
      if (this.lastRemixResult && this.onOpenInStudio) {
        this.onOpenInStudio(this.lastRemixResult);
      }
    });

    document.querySelectorAll('[data-remix-cam-orig]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.origViewer?.setCameraPreset(btn.dataset.remixCamOrig);
      });
    });

    document.querySelectorAll('[data-remix-cam-new]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.remixViewer?.setCameraPreset(btn.dataset.remixCamNew);
      });
    });
  }

  async ensureViewersInitialized() {
    if (this.viewersInitialized) {
      this.origViewer?.onResize();
      this.remixViewer?.onResize();
      return;
    }

    this.origViewer = new Viewer3D({
      stageEl: document.getElementById('remix-orig-stage'),
      fallbackEl: document.getElementById('remix-orig-fallback'),
      fallbackImgEl: document.getElementById('remix-orig-fallback-img'),
      hudStatsEl: document.getElementById('remix-orig-hud')
    });

    this.remixViewer = new Viewer3D({
      stageEl: document.getElementById('remix-new-stage'),
      fallbackEl: document.getElementById('remix-new-fallback'),
      fallbackImgEl: document.getElementById('remix-new-fallback-img'),
      hudStatsEl: document.getElementById('remix-new-hud')
    });

    await Promise.all([this.origViewer.init(), this.remixViewer.init()]);
    this.viewersInitialized = true;
  }

  setStage(stepNum) {
    this.stepperItems.forEach((item) => {
      const s = Number(item.dataset.step);
      item.classList.toggle('active', s === stepNum);
      item.classList.toggle('done', s < stepNum);
    });
  }

  setStatus(state, message = '', detail = '', options = {}) {
    if (!this.statusBannerEl) return;
    if (state === 'idle') {
      this.statusBannerEl.hidden = true;
      this.statusBannerEl.className = 'wizard-status-banner';
      this.statusBannerEl.innerHTML = '';
      return;
    }

    this.statusBannerEl.hidden = false;
    this.statusBannerEl.className = `wizard-status-banner is-${state}`;
    const safeMsg = this._escapeHtml(message);
    const safeDetail = detail ? this._escapeHtml(detail) : '';

    if (state === 'loading') {
      this.statusBannerEl.innerHTML = `
        <div class="wizard-spinner" aria-hidden="true"></div>
        <div class="status-banner-body">
          <strong>${safeMsg}</strong>
          ${safeDetail ? `<p class="status-banner-detail">${safeDetail}</p>` : ''}
        </div>
      `;
    } else if (state === 'error') {
      this.statusBannerEl.innerHTML = `
        <div class="status-banner-body">
          <strong>❌ ${safeMsg}</strong>
          ${safeDetail ? `<p class="status-banner-detail">${safeDetail}</p>` : ''}
          ${
            options.showAiActions
              ? `<div class="status-banner-actions">
                   <button type="button" class="btn btn-primary btn-xs" data-remix-banner="retry">🔄 Riprova Remix</button>
                   <button type="button" class="btn btn-secondary btn-xs" data-remix-banner="copy-prompt">📋 Copia Prompt per Chat AI</button>
                   <button type="button" class="btn btn-outline btn-xs" data-remix-banner="open-config">⚙️ Apri Config API</button>
                 </div>`
              : ''
          }
        </div>
      `;
      this.statusBannerEl.querySelector('[data-remix-banner="retry"]')?.addEventListener('click', () => this.runAiScadRemix());
      this.statusBannerEl.querySelector('[data-remix-banner="copy-prompt"]')?.addEventListener('click', () => this.copyPromptForExternalAI());
      this.statusBannerEl.querySelector('[data-remix-banner="open-config"]')?.addEventListener('click', () => this.onOpenSettings?.());
    } else if (state === 'success') {
      this.statusBannerEl.innerHTML = `
        <div class="status-banner-body">
          <strong>✅ ${safeMsg}</strong>
          ${safeDetail ? `<p class="status-banner-detail">${safeDetail}</p>` : ''}
        </div>
      `;
    }
  }

  setBusy(isBusy, activeTarget = null, busyText = '') {
    if (this.exportStepBtn) {
      this.exportStepBtn.disabled = Boolean(isBusy || !this.parsedMesh);
      const sp = this.exportStepBtn.querySelector('span');
      if (sp) sp.textContent = isBusy && activeTarget === 'step' && busyText ? busyText : this.defaultLabels.step;
    }
    if (this.generateScadBtn) {
      this.generateScadBtn.disabled = Boolean(isBusy || !this.parsedMesh);
      const sp = this.generateScadBtn.querySelector('span');
      if (sp) sp.textContent = isBusy && activeTarget === 'scad' && busyText ? busyText : this.defaultLabels.scad;
    }
    if (this.copyPromptBtn) {
      this.copyPromptBtn.disabled = Boolean(isBusy || !this.parsedMesh);
    }
  }

  /**
   * Step 1 & 2: Parses STL/3MF, extracts geometric features + holes, renders 4 views & 3D original
   */
  async handleMeshFile(file) {
    this.setStage(1);
    this.setBusy(true);
    this.lastStepResult = null;
    this.lastRemixResult = null;
    if (this.outputActionsEl) this.outputActionsEl.hidden = true;
    if (this.scadPreviewEl) this.scadPreviewEl.value = '';
    if (this.stepStatsEl) this.stepStatsEl.hidden = true;

    this.setStatus('loading', `⏳ Parsing mesh "${file.name}" in corso...`, 'Lettura geometria, calcolo normali e verifica manifold...');

    try {
      const parsed = await meshParserService.parseFile(file);
      this.parsedMesh = parsed;

      this.setStage(2);
      this.setStatus(
        'loading',
        '🔍 Riconoscimento feature geometriche e fori...',
        `${parsed.summary.totalTriangles.toLocaleString('it-IT')} triangoli · ${parsed.summary.bodyCount} corpi · clustering facce planari e render 4 viste...`
      );

      // Yield briefly to paint UI status before synchronous geometry extraction
      await new Promise((r) => setTimeout(r, 20));

      const features = geometryFeatureExtractor.extractFeatures(parsed);
      this.features = features;
      this.projectionImages = geometryFeatureExtractor.renderMultiProjectionViews(parsed, 360);

      this.renderMeshSummary(parsed, features);
      this.renderProjections();
      this.renderConstraintsCheckboxes(features);
      this.renderDiagnostics(parsed, features);

      await this.ensureViewersInitialized();
      this.renderOriginalInViewer(parsed);

      this.setStatus(
        'success',
        `Mesh "${file.name}" analizzata!`,
        `Ingombro ${features.dimensions.width} × ${features.dimensions.depth} × ${features.dimensions.height} mm · ${features.summary.planarFaceCount} piani analitici · ${features.holes.length} fori rilevati.`
      );
    } catch (err) {
      const msg = err?.message || String(err);
      this.parsedMesh = null;
      this.features = null;
      this.setStatus('error', `Errore parsing/analisi mesh: ${msg}`);
      this.showToast?.(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  renderMeshSummary(parsed, features) {
    if (!this.summaryGridEl) return;
    const s = features.summary;
    const d = features.dimensions;
    const bodiesHtml = parsed.bodies
      .map(
        (b) =>
          `<span class="remix-body-chip"><span class="color-dot" style="background:${this._escapeHtml(b.colorHex)}"></span>${this._escapeHtml(b.name)} (${b.triangleCount})</span>`
      )
      .join('');

    this.summaryGridEl.hidden = false;
    this.summaryGridEl.innerHTML = `
      <div class="remix-stat-card"><span>Ingombro (X×Y×Z)</span><strong>${d.width} × ${d.depth} × ${d.height} mm</strong></div>
      <div class="remix-stat-card"><span>Triangoli / Piani</span><strong>${s.totalTriangles.toLocaleString('it-IT')} → ${s.planarFaceCount} piani</strong></div>
      <div class="remix-stat-card"><span>Fori / Raccordo est.</span><strong>${s.holeCount} fori · R${s.estimatedCornerRadiusMm} mm</strong></div>
      <div class="remix-stat-card"><span>Manifold / Volume</span><strong>${s.isManifold ? '✅ Watertight' : '⚠️ Aperto'} · ${(s.volumeMm3 / 1000).toFixed(2)} cm³</strong></div>
      <div class="remix-bodies-row">${bodiesHtml}</div>
    `;
  }

  renderProjections() {
    if (!this.projectionsGridEl) return;
    if (!this.projectionImages.length) {
      this.projectionsGridEl.hidden = true;
      return;
    }
    this.projectionsGridEl.hidden = false;
    this.projectionsGridEl.innerHTML = this.projectionImages
      .map(
        (p) => `
        <div class="remix-proj-card">
          <img src="${p.dataUrl}" alt="${this._escapeHtml(p.label)}">
        </div>
      `
      )
      .join('');
  }

  renderConstraintsCheckboxes(features) {
    if (!this.constraintsListEl) return;
    const d = features.dimensions;
    const items = [
      { id: 'dim_x', label: `Larghezza X`, valueText: `${d.width} mm`, checked: true },
      { id: 'dim_y', label: `Profondità Y`, valueText: `${d.depth} mm`, checked: true },
      { id: 'dim_z', label: `Altezza Z`, valueText: `${d.height} mm`, checked: false }
    ];

    for (const h of features.holes) {
      items.push({
        id: h.id,
        label: `${h.label} (${h.through ? 'passante' : `prof. ${h.depth} mm`}, asse ${h.axis})`,
        valueText: `Ø${h.diameter} mm @ (${h.cx.toFixed(1)}, ${h.cy.toFixed(1)})`,
        checked: true
      });
    }

    this.constraintsListEl.hidden = false;
    this.constraintsListEl.innerHTML = items
      .map(
        (it) => `
        <label class="remix-constraint-item">
          <input type="checkbox" class="js-remix-lock-cb" data-label="${this._escapeHtml(it.label)}" data-value="${this._escapeHtml(it.valueText)}" ${it.checked ? 'checked' : ''}>
          <span><strong>${this._escapeHtml(it.label)}:</strong> ${this._escapeHtml(it.valueText)}</span>
          <small class="lock-tag">Blocca quota</small>
        </label>
      `
      )
      .join('');
  }

  renderDiagnostics(parsed, features) {
    if (!this.diagnosticsBoxEl) return;
    const warnings = [];
    const s = features.summary;

    if (!s.isManifold) {
      warnings.push(
        `⚠️ <strong>Mesh non-manifold rilevata</strong> (${s.openEdges} bordi aperti, ${s.nonManifoldEdges} bordi multipli). L'esportazione STEP potrebbe risultare come shell aperta in Fusion 360: suggeriamo di riparare la mesh o usare la <strong>Ricostruzione AI in OpenSCAD</strong>.`
      );
    }

    if (s.totalTriangles > ORGANIC_TRIANGLE_THRESHOLD) {
      warnings.push(
        `⚠️ <strong>Mesh ad alta densità (${s.totalTriangles.toLocaleString('it-IT')} triangoli &gt; 15.000)</strong>: se contiene superfici organiche non planari, la conversione STEP B-Rep diretta può generare molte facce. Consigliamo di decimare la mesh prima oppure usare il <strong>Remix AI in OpenSCAD</strong> per ottenere un solido parametrico leggero.`
      );
    }

    if (warnings.length === 0) {
      this.diagnosticsBoxEl.hidden = true;
      this.diagnosticsBoxEl.innerHTML = '';
    } else {
      this.diagnosticsBoxEl.hidden = false;
      this.diagnosticsBoxEl.innerHTML = warnings.map((w) => `<div class="remix-diag-item">${w}</div>`).join('');
    }
  }

  renderOriginalInViewer(parsed) {
    if (!this.origViewer) return;
    const b = parsed.summary.bounds;
    const viewerParts = parsed.bodies.map((body) => ({
      name: body.name,
      color: body.colorHex,
      positions: body.positions,
      triangleCount: body.triangleCount
    }));

    const metrics = {
      triangles: parsed.summary.totalTriangles,
      vertices: parsed.summary.totalVertices,
      dimensions: { length: b.width, width: b.depth, height: b.height },
      center: [(b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5]
    };

    this.origViewer.renderCompiledParts(viewerParts, metrics, this.projectionImages[3]?.dataUrl || '');
    this.origViewer.setCameraPreset('iso');
  }

  collectLockedConstraints() {
    const locked = [];
    this.constraintsListEl?.querySelectorAll('.js-remix-lock-cb:checked').forEach((cb) => {
      locked.push({
        label: cb.dataset.label || '',
        valueText: cb.dataset.value || ''
      });
    });
    return locked;
  }

  /**
   * Pipeline A: Direct ISO 10303-21 STEP AP214 B-Rep Export
   */
  async runStepExport() {
    if (!this.parsedMesh || !this.features) return;

    this.setStage(3);
    this.setBusy(true, 'step', '⏳ Generazione STEP AP214...');
    this.setStatus('loading', '📐 Generazione solido B-Rep STEP AP214 in corso...', 'Ricostruzione piani analitici, fori cilindrici e colori...');

    try {
      await new Promise((r) => setTimeout(r, 20));
      const result = stepBrepExporter.exportToStep(this.parsedMesh, this.features, {
        baseName: this._getBaseName()
      });
      this.lastStepResult = result;

      if (this.stepStatsEl) {
        this.stepStatsEl.hidden = false;
        this.stepStatsEl.innerHTML = `
          <strong>✅ ${this._escapeHtml(result.fileName)} pronto!</strong>
          <span>${result.stats.bodyCount} corpi · ${result.stats.analyticPlanes} piani analitici · ${result.stats.cylindricalSurfaces} cilindri · ${result.stats.circularEdges} archi circolari · ${result.stats.linearEdges} spigoli lineari</span>
        `;
      }

      this.downloadBlob(new Blob([result.stepText], { type: 'application/step;charset=utf-8' }), result.fileName);
      this.setStatus('success', `Esportazione STEP completata: ${result.fileName}`, `Importabile direttamente in Fusion 360 / FreeCAD (${result.stats.totalFaces} facce B-Rep).`);
      this.showToast?.(`File "${result.fileName}" generato e scaricato!`, 'success');
    } catch (err) {
      const msg = err?.message || String(err);
      this.setStatus('error', `Errore generazione STEP AP214: ${msg}`);
      this.showToast?.(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  /**
   * Pipeline B: AI Multimodal OpenSCAD Parametric Reconstruction + WASM Compile
   */
  async runAiScadRemix() {
    if (!this.parsedMesh || !this.features) return;

    const settings = storageService.getSettings();
    const activeProvider = settings.aiProvider || 'gemini';
    const hasApiKey = Boolean(
      (settings.aiApiKey || settings.providerProfiles?.[activeProvider]?.apiKey || '').trim()
    );

    if (!hasApiKey || activeProvider === 'offline') {
      this.setStatus(
        'error',
        'API Key AI non configurata (HTTP 401).',
        'Apri Config per inserire una chiave Gemini, OpenRouter o Groq, oppure usa "Copia Prompt per Chat AI".',
        { showAiActions: true }
      );
      return;
    }

    this.setStage(3);
    this.setBusy(true, 'scad', '⏳ Generazione Remix .SCAD...');

    const providerCfg = AI_PROVIDERS_CONFIG[activeProvider] || AI_PROVIDERS_CONFIG.gemini;
    const activeModel = settings.aiModel || providerCfg.defaultModel;
    this.setStatus(
      'loading',
      '🤖 Ricostruzione OpenSCAD parametrica con AI in corso...',
      `Provider: ${providerCfg.label} · Modello: ${activeModel} · Invio JSON feature + 4 viste ortografiche...`
    );

    const handleCascadeStatus = (statusMsg) => {
      this.setStatus('loading', statusMsg, 'Catena fallback modelli attiva...');
    };

    try {
      const lockedConstraints = this.collectLockedConstraints();
      const userInstructions = (this.instructionsInputEl?.value || '').trim();
      const prompt = scadRemixPromptBuilder.buildPrompt({
        features: this.features,
        lockedConstraints,
        userInstructions,
        projectionImages: this.projectionImages
      });

      const rawAi = await aiService.invokeMultimodalLLM(
        settings,
        prompt,
        this.projectionImages,
        false,
        { onStatus: handleCascadeStatus }
      );

      let scadCode = aiService.extractCleanScadCode(rawAi);
      scadCode = aiService.ensureManifoldCompliance(scadCode);

      const validation = scadRemixPromptBuilder.validateGeneratedScad(scadCode);
      if (validation.hasPolyhedron) {
        this.setStatus(
          'loading',
          '🔧 Rimozione polyhedron() e conversione in primitive CAD pulite...',
          'L\'AI aveva usato polyhedron(): richiedo riscrittura con cube/cylinder/linear_extrude...'
        );
        scadCode = await aiService.autoFixManifoldScript(
          scadCode,
          'VIETATO usare polyhedron(). Riscrivi usando SOLO primitive CAD pulite (cube, cylinder, linear_extrude, hull, difference, union) con tab Customizer /* [Dimensioni Principali] */.',
          this.features.dimensions.exact,
          this._getBaseName(),
          [],
          handleCascadeStatus
        );
      }

      if (this.scadPreviewEl) {
        this.scadPreviewEl.value = scadCode;
      }

      // Step 4: Compile in OpenSCAD WASM Web Worker (+ 1 auto-fix attempt on syntax error)
      this.setStage(4);
      let compileResult = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        this.setStatus(
          'loading',
          `⚙️ Compilazione OpenSCAD WASM (tentativo ${attempt}/2)...`,
          'Generazione mesh .STL e .3MF multicolore per anteprima affiancata...'
        );
        compileResult = await this.compileScadWithWorker(scadCode);
        if (compileResult.ok) break;

        if (attempt < 2) {
          this.setStatus('loading', '🔧 Auto-Fix sintassi OpenSCAD in corso...', compileResult.error);
          scadCode = await aiService.autoFixManifoldScript(
            scadCode,
            compileResult.error,
            this.features.dimensions.exact,
            this._getBaseName(),
            [],
            handleCascadeStatus
          );
          if (this.scadPreviewEl) this.scadPreviewEl.value = scadCode;
        }
      }

      if (!compileResult || !compileResult.ok) {
        throw new Error(
          `Errore compilazione OpenSCAD: ${compileResult?.error || 'sintassi non valida'}. Puoi copiare il prompt o modificare il codice nello Studio 3D.`
        );
      }

      const dims = compileResult.metrics?.dimensions || {
        length: this.features.dimensions.width,
        width: this.features.dimensions.depth,
        height: this.features.dimensions.height
      };

      const slug = `${this._getBaseName().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'remix'}-remix`;
      this.lastRemixResult = {
        slug,
        source: 'local',
        scad: compileResult.scadCode || scadCode,
        stlBuffer: compileResult.stlBuffer,
        threemfBuffer: compileResult.threemfBuffer,
        viewerParts: compileResult.viewerParts,
        metrics: compileResult.metrics,
        previewDataUrl: this.projectionImages[3]?.dataUrl || './icon-512.png',
        meta: {
          slug,
          name: `${this._getBaseName()} (Remix)`,
          category: 'Altro / Custom 3D',
          description: userInstructions || `Remix parametrico OpenSCAD generato da ${this.parsedMesh.fileName}`,
          dimensions: dims,
          tags: ['Remix', 'OpenSCAD', 'Manifold', 'STL', '3MF'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      };

      await this.ensureViewersInitialized();
      this.remixViewer.renderCompiledParts(
        compileResult.viewerParts || [],
        compileResult.metrics || { dimensions: dims },
        this.projectionImages[3]?.dataUrl || ''
      );
      this.remixViewer.setCameraPreset('iso');

      if (this.outputActionsEl) this.outputActionsEl.hidden = false;

      this.setStatus(
        'success',
        'Remix OpenSCAD generato e compilato!',
        `${compileResult.metrics.triangles.toLocaleString('it-IT')} triangoli · ${dims.length} × ${dims.width} × ${dims.height} mm · Pronto per download .SCAD/.STL/.3MF o apertura in Studio 3D.`
      );
      this.showToast?.('Remix parametrico compilato con successo!', 'success');
    } catch (err) {
      const msg = err?.message || String(err);
      this.setStatus('error', msg, 'Verifica la chiave AI in Config oppure usa "Copia Prompt per Chat AI".', {
        showAiActions: true
      });
      this.showToast?.(msg, 'error');
    } finally {
      this.setBusy(false);
    }
  }

  async copyPromptForExternalAI() {
    if (!this.features) return;
    const promptText = scadRemixPromptBuilder.buildPrompt({
      features: this.features,
      lockedConstraints: this.collectLockedConstraints(),
      userInstructions: (this.instructionsInputEl?.value || '').trim(),
      projectionImages: this.projectionImages
    });

    try {
      await navigator.clipboard.writeText(promptText);
      this.setStatus('success', 'Prompt Remix copiato negli appunti!', 'Incollalo nella tua Chat AI allegando uno screenshot della mesh.');
      this.showToast?.('Prompt Remix copiato negli appunti!', 'success');
    } catch {
      this.showToast?.('Copia negli appunti non consentita dal browser.', 'warning');
    }
  }

  reset() {
    this.parsedMesh = null;
    this.features = null;
    this.projectionImages = [];
    this.lastStepResult = null;
    this.lastRemixResult = null;
    this.setStage(1);
    this.setStatus('idle');
    this.setBusy(false);
    if (this.summaryGridEl) { this.summaryGridEl.hidden = true; this.summaryGridEl.innerHTML = ''; }
    if (this.projectionsGridEl) { this.projectionsGridEl.hidden = true; this.projectionsGridEl.innerHTML = ''; }
    if (this.constraintsListEl) { this.constraintsListEl.hidden = true; this.constraintsListEl.innerHTML = ''; }
    if (this.diagnosticsBoxEl) { this.diagnosticsBoxEl.hidden = true; this.diagnosticsBoxEl.innerHTML = ''; }
    if (this.stepStatsEl) { this.stepStatsEl.hidden = true; this.stepStatsEl.innerHTML = ''; }
    if (this.outputActionsEl) this.outputActionsEl.hidden = true;
    if (this.scadPreviewEl) this.scadPreviewEl.value = '';
    if (this.instructionsInputEl) this.instructionsInputEl.value = '';
  }

  _getBaseName() {
    return (this.parsedMesh?.fileName || 'mesh').replace(/\.(stl|3mf)$/i, '') || 'mesh';
  }

  _escapeHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
