/**
 * Board2CAD — GitHub REST API Sync Service
 * Esegue il commit diretto di model.scad, model.stl, model.3mf, preview.png, meta.json
 * nella cartella models/<slug>/ del repository GitHub e aggiorna models/index.json.
 */

import { storageService } from './storageService.js';

export class GitHubService {
  /**
   * Verifica che le credenziali GitHub siano configurate
   */
  validateConfig(settings) {
    if (!settings.ghToken || !settings.ghOwner || !settings.ghRepo) {
      throw new Error(
        'Configura GitHub Owner, Nome Repository e Personal Access Token nelle Impostazioni prima di salvare su GitHub.'
      );
    }
  }

  /**
   * Converte ArrayBuffer / Uint8Array / String in Base64 compatibile con GitHub Contents API
   */
  toBase64(input) {
    if (typeof input === 'string') {
      const bytes = new TextEncoder().encode(input);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    }
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  /**
   * Legge lo SHA di un file esistente su GitHub (se presente) per poterlo aggiornare
   */
  async getFileSha(settings, path) {
    const url = `https://api.github.com/repos/${encodeURIComponent(settings.ghOwner)}/${encodeURIComponent(settings.ghRepo)}/contents/${path}?ref=${encodeURIComponent(settings.ghBranch || 'main')}`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${settings.ghToken}`
      }
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Errore lettura GitHub (${path}): HTTP ${res.status} ${txt}`);
    }
    const data = await res.json();
    return data;
  }

  /**
   * Carica o aggiorna un singolo file su GitHub tramite PUT /repos/{owner}/{repo}/contents/{path}
   */
  async putFile(settings, path, base64Content, commitMessage) {
    const existing = await this.getFileSha(settings, path);
    const url = `https://api.github.com/repos/${encodeURIComponent(settings.ghOwner)}/${encodeURIComponent(settings.ghRepo)}/contents/${path}`;

    const body = {
      message: commitMessage,
      content: base64Content,
      branch: settings.ghBranch || 'main'
    };
    if (existing && existing.sha) {
      body.sha = existing.sha;
    }

    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.ghToken}`
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Commit fallito per ${path}: HTTP ${res.status} — ${errText}`);
    }
    return res.json();
  }

  /**
   * Salva l'intera cartella del modello in models/<slug>/ e aggiorna models/index.json
   */
  async pushModelToGitHub(modelData, onProgress = () => {}) {
    const settings = storageService.getSettings();
    this.validateConfig(settings);

    const slug = modelData.slug;
    const baseDir = `models/${slug}`;
    const commitPrefix = `feat(models): add/update 3D PCB model ${slug}`;

    onProgress(`Caricamento ${baseDir}/model.scad...`);
    await this.putFile(
      settings,
      `${baseDir}/model.scad`,
      this.toBase64(modelData.scad || ''),
      `${commitPrefix} [model.scad]`
    );

    onProgress(`Caricamento ${baseDir}/meta.json...`);
    await this.putFile(
      settings,
      `${baseDir}/meta.json`,
      this.toBase64(JSON.stringify(modelData.meta, null, 2)),
      `${commitPrefix} [meta.json]`
    );

    if (modelData.stlBuffer) {
      onProgress(`Caricamento ${baseDir}/model.stl...`);
      await this.putFile(
        settings,
        `${baseDir}/model.stl`,
        this.toBase64(modelData.stlBuffer),
        `${commitPrefix} [model.stl]`
      );
    }

    if (modelData.threemfBuffer) {
      onProgress(`Caricamento ${baseDir}/model.3mf...`);
      await this.putFile(
        settings,
        `${baseDir}/model.3mf`,
        this.toBase64(modelData.threemfBuffer),
        `${commitPrefix} [model.3mf]`
      );
    }

    const pngBytes = await storageService.dataUrlOrUrlToUint8Array(modelData.previewDataUrl);
    if (pngBytes) {
      onProgress(`Caricamento ${baseDir}/preview.png...`);
      await this.putFile(
        settings,
        `${baseDir}/preview.png`,
        this.toBase64(pngBytes),
        `${commitPrefix} [preview.png]`
      );
    }

    // Aggiorna models/index.json
    onProgress('Aggiornamento indice models/index.json...');
    let indexObj = { version: '1.0.0', updatedAt: new Date().toISOString(), models: [] };
    const existingIndex = await this.getFileSha(settings, 'models/index.json');
    if (existingIndex && existingIndex.content) {
      try {
        const decoded = this.decodeBase64Utf8(existingIndex.content);
        indexObj = JSON.parse(decoded);
      } catch {
        // Mantiene oggetto di default
      }
    }

    const summaryEntry = {
      slug,
      name: modelData.meta.name,
      category: modelData.meta.category || 'Custom PCB',
      dimensions: modelData.meta.dimensions,
      description: modelData.meta.description || '',
      tags: modelData.meta.tags || ['pcb', 'openscad', '3mf', 'stl'],
      preview: `./models/${slug}/preview.png`,
      files: {
        scad: `./models/${slug}/model.scad`,
        stl: `./models/${slug}/model.stl`,
        threemf: `./models/${slug}/model.3mf`,
        meta: `./models/${slug}/meta.json`
      },
      updatedAt: new Date().toISOString()
    };

    const idx = (indexObj.models || []).findIndex((m) => m.slug === slug);
    if (idx >= 0) {
      indexObj.models[idx] = summaryEntry;
    } else {
      indexObj.models = [summaryEntry, ...(indexObj.models || [])];
    }
    indexObj.updatedAt = new Date().toISOString();

    await this.putFile(
      settings,
      'models/index.json',
      this.toBase64(JSON.stringify(indexObj, null, 2)),
      `chore(models): update index.json for ${slug}`
    );

    return true;
  }

  /**
   * Decodifica una stringa Base64 restituita da GitHub Contents API preservando correttamente UTF-8
   */
  decodeBase64Utf8(b64String = '') {
    const clean = String(b64String || '').replace(/\s/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  /**
   * Legge l'indice remoto models/index.json direttamente dal repository GitHub
   */
  async getRemoteModelsIndex(settings) {
    const existing = await this.getFileSha(settings, 'models/index.json');
    if (!existing || !existing.content) {
      return { models: [] };
    }
    try {
      const parsed = JSON.parse(this.decodeBase64Utf8(existing.content));
      return {
        ...parsed,
        models: Array.isArray(parsed.models) ? parsed.models : []
      };
    } catch {
      return { models: [] };
    }
  }

  /**
   * Confronta tutti i modelli locali salvati (IndexedDB) con quelli presenti su GitHub (models/index.json).
   * Classifica ciascun modello come:
   *  - NEW: assente su GitHub
   *  - NEWER: presente su GitHub ma la versione locale è più recente (richiede conferma sovrascrittura)
   *  - SAME_OR_OLDER: già allineato o meno recente rispetto al remoto
   */
  async compareLocalModelsWithRemote(localModels = [], onProgress = () => {}) {
    const settings = storageService.getSettings();
    this.validateConfig(settings);

    onProgress(`Lettura models/index.json da ${settings.ghOwner}/${settings.ghRepo} (${settings.ghBranch || 'main'})...`);
    const remoteIndex = await this.getRemoteModelsIndex(settings);
    const remoteBySlug = new Map();
    for (const rm of remoteIndex.models) {
      if (rm && rm.slug) remoteBySlug.set(rm.slug, rm);
    }

    const comparisons = [];
    for (const lm of localModels) {
      const slug = lm.slug;
      const remoteEntry = remoteBySlug.get(slug) || null;
      const localDateStr = lm.updatedAt || lm.meta?.updatedAt || lm.createdAt || null;
      const remoteDateStr = remoteEntry?.updatedAt || null;
      const localMs = localDateStr ? Date.parse(localDateStr) || 0 : 0;
      const remoteMs = remoteDateStr ? Date.parse(remoteDateStr) || 0 : 0;

      let status = 'NEW';
      let reason = 'Nuovo modello (assente su GitHub)';

      if (remoteEntry) {
        if (localMs > remoteMs + 1000 || !remoteMs) {
          status = 'NEWER';
          reason = remoteDateStr
            ? `Locale più recente del remoto (${new Date(remoteDateStr).toLocaleString('it-IT')}) — sovrascrittura`
            : 'Modificato localmente — sovrascrittura su GitHub';
        } else {
          status = 'SAME_OR_OLDER';
          reason = 'Già allineato o meno recente rispetto a GitHub';
        }
      }

      comparisons.push({
        slug,
        name: lm.name || lm.meta?.name || slug,
        category: lm.category || lm.meta?.category || 'Custom PCB',
        localUpdatedAt: localDateStr,
        remoteUpdatedAt: remoteDateStr,
        status,
        reason,
        selected: status === 'NEW' || status === 'NEWER'
      });
    }

    return comparisons;
  }

  /**
   * Verifica lo stato remoto di un singolo modello prima del push (per chiedere conferma in caso di sovrascrittura)
   */
  async checkSingleModelRemoteStatus(modelData) {
    const settings = storageService.getSettings();
    this.validateConfig(settings);

    const slug = modelData.slug;
    const remoteIndex = await this.getRemoteModelsIndex(settings);
    const remoteEntry = remoteIndex.models.find((m) => m.slug === slug) || null;
    const remoteMetaFile = remoteEntry ? null : await this.getFileSha(settings, `models/${slug}/meta.json`);

    const exists = Boolean(remoteEntry || remoteMetaFile);
    const remoteUpdatedAt = remoteEntry?.updatedAt || null;
    const localUpdatedAt = modelData.meta?.updatedAt || modelData.updatedAt || null;
    const localMs = localUpdatedAt ? Date.parse(localUpdatedAt) || 0 : Date.now();
    const remoteMs = remoteUpdatedAt ? Date.parse(remoteUpdatedAt) || 0 : 0;

    return {
      exists,
      remoteUpdatedAt,
      localUpdatedAt,
      isLocalNewer: !exists || !remoteMs || localMs > remoteMs + 1000
    };
  }

  /**
   * Esegue il push sequenziale di una lista di modelli completi verso GitHub
   */
  async pushMultipleModelsToGitHub(fullModels = [], onProgress = () => {}) {
    const pushedSlugs = [];
    for (let i = 0; i < fullModels.length; i++) {
      const m = fullModels[i];
      await this.pushModelToGitHub(m, (msg) => {
        onProgress(`[${i + 1}/${fullModels.length}] ${m.slug}: ${msg}`);
      });
      pushedSlugs.push(m.slug);
    }
    return pushedSlugs;
  }

  /**
   * Calcola lo SHA-1 Git del blob ("blob <len>\0<bytes>") via Web Crypto API
   * per confrontare i file locali con gli SHA restituiti dalla GitHub Contents API.
   */
  async computeGitBlobSha(uint8Bytes) {
    const bytes = uint8Bytes instanceof Uint8Array ? uint8Bytes : new Uint8Array(uint8Bytes);
    const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
    const combined = new Uint8Array(header.byteLength + bytes.byteLength);
    combined.set(header, 0);
    combined.set(bytes, header.byteLength);
    const hashBuf = await crypto.subtle.digest('SHA-1', combined);
    return Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /**
   * Recupera lo SHA dei file presenti ricorsivamente in una cartella remota su GitHub.
   * Restituisce una Map<path, { sha, size }>. Se la cartella non esiste (404), restituisce Map vuota.
   */
  async listRemoteDirRecursive(settings, dirPath) {
    const map = new Map();
    const cleanDir = String(dirPath || '').replace(/^\/+|\/+$/g, '');
    if (!cleanDir) return map;

    const visit = async (currentPath) => {
      const encoded = currentPath.split('/').map(encodeURIComponent).join('/');
      const url = `https://api.github.com/repos/${encodeURIComponent(settings.ghOwner)}/${encodeURIComponent(settings.ghRepo)}/contents/${encoded}?ref=${encodeURIComponent(settings.ghBranch || 'main')}`;
      const res = await fetch(url, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${settings.ghToken}`
        }
      });

      if (res.status === 404) return;
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`Impossibile leggere ${currentPath} su GitHub (HTTP ${res.status}): ${txt}`);
      }

      const data = await res.json();
      const entries = Array.isArray(data) ? data : [data];
      for (const entry of entries) {
        if (entry.type === 'file') {
          map.set(entry.path, { sha: entry.sha, size: entry.size });
        } else if (entry.type === 'dir') {
          await visit(entry.path);
        }
      }
    };

    await visit(cleanDir);
    return map;
  }

  /**
   * Recupera il timestamp dell'ultimo commit remoto per un singolo file (in ms epoch, o 0 se assente)
   */
  async getLatestCommitTimestampMs(settings, filePath) {
    const url = `https://api.github.com/repos/${encodeURIComponent(settings.ghOwner)}/${encodeURIComponent(settings.ghRepo)}/commits?path=${encodeURIComponent(filePath)}&sha=${encodeURIComponent(settings.ghBranch || 'main')}&per_page=1`;
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${settings.ghToken}`
      }
    });
    if (!res.ok) return 0;
    const commits = await res.json();
    const dateStr = commits?.[0]?.commit?.committer?.date || commits?.[0]?.commit?.author?.date;
    const parsed = dateStr ? Date.parse(dateStr) : 0;
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  /**
   * Analizza una lista di file locali rispetto al branch remoto su GitHub (Dry Run Smart Push CAD).
   * Classifica ciascun file come NEW, MODIFIED, NEWER_MTIME o UNCHANGED.
   */
  async analyzeSmartPushFiles(localItems, targetDir = 'cad/starfinder-enclosure', onProgress = () => {}) {
    const settings = storageService.getSettings();
    this.validateConfig(settings);

    const cleanDir = String(targetDir || 'cad/starfinder-enclosure').replace(/^\/+|\/+$/g, '');
    onProgress(`Lettura albero remoto '${cleanDir}' su ${settings.ghOwner}/${settings.ghRepo} (${settings.ghBranch || 'main'})...`);
    const remoteFiles = await this.listRemoteDirRecursive(settings, cleanDir);

    const results = [];
    for (let i = 0; i < localItems.length; i++) {
      const item = localItems[i];
      const relPath = `${cleanDir}/${item.relName.replace(/^\/+/, '')}`;
      onProgress(`Confronto (${i + 1}/${localItems.length}): ${relPath}...`);

      const bytes = new Uint8Array(await item.file.arrayBuffer());
      const localSha = await this.computeGitBlobSha(bytes);
      const localMtimeMs = Number(item.file.lastModified || 0);
      const remoteInfo = remoteFiles.get(relPath);

      let status = 'UNCHANGED';
      let reason = `Identico a origin/${settings.ghBranch || 'main'}`;
      let remoteCommitMs = 0;

      if (!remoteInfo) {
        status = 'NEW';
        reason = `Assente su origin/${settings.ghBranch || 'main'}`;
      } else if (remoteInfo.sha !== localSha) {
        status = 'MODIFIED';
        reason = 'Contenuto diverso dal remoto (SHA modificato)';
      } else {
        remoteCommitMs = await this.getLatestCommitTimestampMs(settings, relPath);
        if (remoteCommitMs > 0 && localMtimeMs > remoteCommitMs + 1000) {
          status = 'NEWER_MTIME';
          reason = "mtime locale più recente dell'ultimo commit remoto";
        }
      }

      results.push({
        file: item.file,
        bytes,
        relName: item.relName,
        remotePath: relPath,
        size: bytes.byteLength,
        localSha,
        remoteSha: remoteInfo?.sha || null,
        localMtimeMs,
        remoteCommitMs,
        status,
        reason,
        selected: status !== 'UNCHANGED'
      });
    }

    return results;
  }

  /**
   * Esegue il push su GitHub SOLO dei file selezionati nello Smart Push CAD
   */
  async pushSmartFiles(selectedItems, targetDir = 'cad/starfinder-enclosure', onProgress = () => {}) {
    const settings = storageService.getSettings();
    this.validateConfig(settings);

    const cleanDir = String(targetDir || 'cad/starfinder-enclosure').replace(/^\/+|\/+$/g, '');
    const pushed = [];

    for (let i = 0; i < selectedItems.length; i++) {
      const item = selectedItems[i];
      const path = item.remotePath || `${cleanDir}/${item.relName.replace(/^\/+/, '')}`;
      onProgress(`Upload (${i + 1}/${selectedItems.length}): ${path}...`);
      const bytes = item.bytes || new Uint8Array(await item.file.arrayBuffer());
      const commitMsg = `chore(cad): smart push ${path} [${item.status}]`;
      await this.putFile(settings, path, this.toBase64(bytes), commitMsg);
      pushed.push(path);
    }

    return pushed;
  }
}

export const githubService = new GitHubService();
