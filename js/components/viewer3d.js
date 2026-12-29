/**
 * Board2CAD — Interactive Three.js 3D CAD Studio Viewer (js/components/viewer3d.js)
 * Upgraded with OpenForge Studio Rendering Architecture:
 *   - Z-up orientation coherent with OpenSCAD & 3D print slicers
 *   - ACESFilmicToneMapping + 5-point studio lighting (including bottom fill for holes/pockets)
 *   - flatShading + EdgesGeometry(25°) crisp mechanical edge overlay
 *   - Dynamic bounding-sphere auto-framing (frameModel) & adaptive millimeter grid/axes
 *   - ResizeObserver, WebGL context-loss handling, PNG capture & static PNG fallback
 */

export class Viewer3D {
  constructor({ stageEl, fallbackEl, fallbackImgEl, hudStatsEl }) {
    this.stageEl = stageEl;
    this.fallbackEl = fallbackEl;
    this.fallbackImgEl = fallbackImgEl;
    this.hudStatsEl = hudStatsEl;

    this.THREE = null;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.helpersGroup = null;
    this.boardGroup = null;
    this.resizeObserver = null;

    this.webglSupported = false;
    this.multicolorMode = true;
    this.wireframeMode = false;
    this.gridVisible = true;
    this.lastViewerParts = [];
    this.currentBoardSize = { length: 86, width: 50, height: 11.2 };
    this.currentBounds = null;
  }

  /**
   * Inizializza WebGL e Three.js con fallback automatico su immagine statica
   */
  async init() {
    if (!this.checkWebGLSupport()) {
      console.warn('[Viewer3D] WebGL non disponibile su questo dispositivo: attivo fallback statico PNG.');
      this.enableStaticFallback();
      return false;
    }

    try {
      const [THREE, OrbitModule] = await Promise.all([
        import('three'),
        import('three/addons/controls/OrbitControls.js')
      ]);

      this.THREE = THREE;
      const OrbitControls = OrbitModule.OrbitControls;

      const width = Math.max(1, this.stageEl.clientWidth || 720);
      const height = Math.max(1, this.stageEl.clientHeight || 480);

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x060a12);

      // Telecamera prospettica Z-up PRIMA di creare OrbitControls (coerente con OpenSCAD)
      this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 5000);
      this.camera.up.set(0, 0, 1);
      this.camera.position.set(85, -95, 72);

      // Renderer WebGL ACES Filmic con preserveDrawingBuffer per cattura PNG (preview.png)
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance'
      });
      this.renderer.setSize(width, height);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.08;

      this.renderer.domElement.addEventListener('webglcontextlost', (event) => {
        event.preventDefault();
        console.warn('[Viewer3D] Contesto WebGL perso dalla GPU.');
      });

      this.stageEl.insertBefore(this.renderer.domElement, this.stageEl.firstChild);

      // OrbitControls (Mouse + Touch pinch/rotate)
      this.controls = new OrbitControls(this.camera, this.renderer.domElement);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.screenSpacePanning = true;
      this.controls.maxDistance = 3500;
      this.controls.minDistance = 2;

      // Illuminazione Studio CAD a 5 punti (OpenForge): mette in risalto spigoli, fori e tasche anche dal basso
      const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.95);
      hemiLight.position.set(0, 0, 100);
      this.scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
      keyLight.position.set(60, -70, 95);
      this.scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0x22d3ee, 0.72);
      rimLight.position.set(-75, 65, 55);
      this.scene.add(rimLight);

      const bottomLight = new THREE.DirectionalLight(0xcbd5e1, 0.72);
      bottomLight.position.set(-45, -55, -90);
      this.scene.add(bottomLight);

      const fillLight = new THREE.DirectionalLight(0xf59e0b, 0.24);
      fillLight.position.set(65, 70, -50);
      this.scene.add(fillLight);

      // Gruppo contenitore del modello 3D
      this.boardGroup = new THREE.Group();
      this.boardGroup.name = 'compiled_model';
      this.scene.add(this.boardGroup);

      this.rebuildHelpers(120);

      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.onResize());
        this.resizeObserver.observe(this.stageEl);
      } else {
        window.addEventListener('resize', () => this.onResize());
      }

      this.webglSupported = true;
      this.hideStaticFallback();
      this.animate();
      return true;
    } catch (err) {
      console.warn('[Viewer3D] Caricamento Three.js non riuscito, attivo fallback immagine preview.png:', err);
      this.enableStaticFallback();
      return false;
    }
  }

  /**
   * Costruisce dinamicamente griglia millimetrata e assi X/Y/Z sul piano Z = 0
   */
  rebuildHelpers(spanMm = 120) {
    if (!this.scene || !this.THREE) return;
    const THREE = this.THREE;

    if (this.helpersGroup) {
      this.scene.remove(this.helpersGroup);
      this.helpersGroup.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }

    const size = Math.max(40, Math.ceil(spanMm / 10) * 10);
    const divisions = Math.max(8, Math.min(40, Math.round(size / 5)));

    this.helpersGroup = new THREE.Group();
    this.helpersGroup.name = 'spatial_helpers';

    const grid = new THREE.GridHelper(size, divisions, 0x0ea5e9, 0x1e293b);
    grid.rotation.x = Math.PI / 2;
    grid.position.set(0, 0, -0.05);
    const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
    gridMats.forEach((mat) => {
      mat.transparent = true;
      mat.opacity = 0.55;
      mat.depthWrite = false;
    });
    this.helpersGroup.add(grid);

    const axisLen = Math.max(20, size * 0.42);
    const axisGeo = new THREE.BufferGeometry();
    const positions = new Float32Array([
      0, 0, 0.02, axisLen, 0, 0.02,
      0, 0, 0.02, 0, axisLen, 0.02,
      0, 0, 0.0, 0, 0, axisLen
    ]);
    const colors = new Float32Array([
      0.94, 0.27, 0.27, 0.94, 0.27, 0.27,
      0.13, 0.77, 0.37, 0.13, 0.77, 0.37,
      0.13, 0.83, 0.93, 0.13, 0.83, 0.93
    ]);
    axisGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    axisGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    const axisMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92
    });
    this.helpersGroup.add(new THREE.LineSegments(axisGeo, axisMat));

    this.helpersGroup.visible = this.gridVisible;
    this.scene.add(this.helpersGroup);
  }

  checkWebGLSupport() {
    try {
      const canvas = document.createElement('canvas');
      return Boolean(
        window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
      );
    } catch {
      return false;
    }
  }

  enableStaticFallback(previewUrl) {
    this.webglSupported = false;
    if (this.fallbackEl) this.fallbackEl.hidden = false;
    if (previewUrl && this.fallbackImgEl) this.fallbackImgEl.src = previewUrl;
  }

  hideStaticFallback() {
    if (this.fallbackEl) this.fallbackEl.hidden = true;
  }

  setFallbackImage(previewUrl) {
    if (this.fallbackImgEl && previewUrl) this.fallbackImgEl.src = previewUrl;
  }

  /**
   * Renderizza le parti 3D compilate dal Web Worker OpenSCAD WASM / CSG
   * con flatShading, EdgesGeometry(25°) e auto-framing dinamico.
   */
  renderCompiledParts(viewerParts = [], metrics = {}, previewUrl = '') {
    this.setFallbackImage(previewUrl);
    this.lastViewerParts = viewerParts;

    if (metrics.dimensions) {
      this.currentBoardSize = metrics.dimensions;
    }

    if (this.hudStatsEl) {
      const tris = metrics.triangles ?? viewerParts.reduce((a, p) => a + (p.triangleCount || 0), 0);
      const verts = metrics.vertices ?? tris * 3;
      const engineTag = metrics.engine ? ` · ${metrics.engine}` : '';
      this.hudStatsEl.textContent = `Triangoli: ${tris.toLocaleString('it-IT')} · Vertici: ${verts.toLocaleString('it-IT')}${engineTag}`;
    }

    if (!this.webglSupported || !this.THREE || !this.boardGroup) {
      this.enableStaticFallback(previewUrl);
      return;
    }

    const THREE = this.THREE;

    // Pulisce le mesh e le linee spigolo precedenti liberando la GPU
    while (this.boardGroup.children.length > 0) {
      const child = this.boardGroup.children.pop();
      child.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
    }

    const centerXY = Array.isArray(metrics.center)
      ? metrics.center
      : [(this.currentBoardSize.length || 86) * 0.5, (this.currentBoardSize.width || 50) * 0.5];
    const cxOffset = -centerXY[0];
    const cyOffset = -centerXY[1];

    const totalBox = new THREE.Box3();

    for (const part of viewerParts) {
      const geom = new THREE.BufferGeometry();
      const posArray = part.positions instanceof Float32Array ? part.positions : new Float32Array(part.positions);
      geom.setAttribute('position', new THREE.BufferAttribute(posArray, 3));
      geom.computeVertexNormals();
      geom.computeBoundingBox();

      const displayColor = this.multicolorMode ? (part.color || '#38bdf8') : '#38bdf8';
      const isMetal = /Pad|Pin|USB|Shield|MicroSD/i.test(part.name || '');
      const isScreen = /Screen|Bezel/i.test(part.name || '');

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(displayColor),
        roughness: isMetal ? 0.28 : isScreen ? 0.18 : 0.42,
        metalness: isMetal ? 0.65 : 0.18,
        flatShading: true,
        wireframe: this.wireframeMode,
        side: THREE.DoubleSide
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(cxOffset, cyOffset, 0);
      this.boardGroup.add(mesh);

      // Linee spigolo nette (OpenForge EdgesGeometry 25°) per fori, smussi e dettagli meccanici
      if (posArray.length > 0 && posArray.length <= 600000) {
        const edgesGeo = new THREE.EdgesGeometry(geom, 25);
        const edgesMat = new THREE.LineBasicMaterial({
          color: 0x0c4a6e,
          transparent: true,
          opacity: 0.65
        });
        const edges = new THREE.LineSegments(edgesGeo, edgesMat);
        edges.name = 'part_edges';
        edges.position.set(cxOffset, cyOffset, 0);
        edges.visible = !this.wireframeMode;
        this.boardGroup.add(edges);
      }

      if (geom.boundingBox) {
        const shifted = geom.boundingBox.clone();
        shifted.min.x += cxOffset;
        shifted.min.y += cyOffset;
        shifted.max.x += cxOffset;
        shifted.max.y += cyOffset;
        totalBox.union(shifted);
      }
    }

    if (!totalBox.isEmpty()) {
      const center = new THREE.Vector3();
      const sphere = new THREE.Sphere();
      totalBox.getCenter(center);
      totalBox.getBoundingSphere(sphere);
      this.currentBounds = {
        center,
        radius: Math.max(sphere.radius, 1),
        box: totalBox
      };
      const maxExtent = Math.max(
        Math.abs(totalBox.min.x), Math.abs(totalBox.max.x),
        Math.abs(totalBox.min.y), Math.abs(totalBox.max.y),
        this.currentBoardSize.length || 60,
        this.currentBoardSize.width || 60
      );
      this.rebuildHelpers(maxExtent * 2.4);
      this.frameModel();
    }

    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Inquadra automaticamente qualsiasi modello in vista isometrica 3/4 in base al bounding sphere
   */
  frameModel() {
    if (!this.camera || !this.controls || !this.THREE || !this.currentBounds) return;
    const THREE = this.THREE;
    const { center, radius } = this.currentBounds;
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const fitDistance = Math.max((radius / Math.sin(fovRad / 2)) * 1.18, 12);

    const dir = new THREE.Vector3(0.72, -0.82, 0.62).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, fitDistance);
    this.camera.near = Math.max(0.05, fitDistance / 200);
    this.camera.far = Math.max(2000, fitDistance * 20);
    this.camera.updateProjectionMatrix();

    this.controls.minDistance = Math.max(1.5, radius * 0.25);
    this.controls.maxDistance = Math.max(250, radius * 18);
    this.controls.update();
  }

  toggleColorMode() {
    this.multicolorMode = !this.multicolorMode;
    if (this.lastViewerParts.length > 0) {
      this.renderCompiledParts(this.lastViewerParts, { dimensions: this.currentBoardSize });
    }
    return this.multicolorMode;
  }

  toggleWireframe() {
    this.wireframeMode = !this.wireframeMode;
    if (this.boardGroup) {
      this.boardGroup.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          obj.material.wireframe = this.wireframeMode;
          obj.material.needsUpdate = true;
        }
        if (obj.name === 'part_edges') {
          obj.visible = !this.wireframeMode;
        }
      });
    }
    return this.wireframeMode;
  }

  toggleGrid() {
    this.gridVisible = !this.gridVisible;
    if (this.helpersGroup) {
      this.helpersGroup.visible = this.gridVisible;
    }
    return this.gridVisible;
  }

  setCameraPreset(preset = 'iso') {
    if (!this.camera || !this.controls || !this.THREE) return;
    if (preset === 'iso' && this.currentBounds) {
      this.frameModel();
      return;
    }

    const center = this.currentBounds?.center || new this.THREE.Vector3(0, 0, 0);
    const radius = this.currentBounds?.radius || Math.max(this.currentBoardSize.length || 86, this.currentBoardSize.width || 50) * 0.6;
    const dist = Math.max(radius * 2.4, 20);

    this.controls.target.copy(center);

    switch (preset) {
      case 'top':
        this.camera.position.set(center.x, center.y - 0.01, center.z + dist);
        break;
      case 'front':
        this.camera.position.set(center.x, center.y - dist, center.z + radius * 0.15);
        break;
      case 'bottom':
        this.camera.position.set(center.x, center.y + 0.01, center.z - dist);
        break;
      case 'iso':
      default:
        this.camera.position.set(center.x + dist * 0.65, center.y - dist * 0.75, center.z + dist * 0.58);
        break;
    }

    this.controls.update();
  }

  capturePreviewPng() {
    if (this.webglSupported && this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL('image/png');
    }
    return this.fallbackImgEl ? this.fallbackImgEl.src : '';
  }

  onResize() {
    if (!this.webglSupported || !this.renderer || !this.camera || !this.stageEl) return;
    const w = Math.max(1, this.stageEl.clientWidth || 720);
    const h = Math.max(1, this.stageEl.clientHeight || 480);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  animate() {
    if (!this.webglSupported) return;
    requestAnimationFrame(() => this.animate());
    if (this.controls) this.controls.update();
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
