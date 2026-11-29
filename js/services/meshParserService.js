/**
 * Board2CAD — Mesh Parser Service (js/services/meshParserService.js)
 * Pure Vanilla ES6+ client-side parser for .STL (ASCII & Binary) and .3MF (XML/ZIP via JSZip).
 * Computes welded indexed topology, normals, bounding box, volume, surface area,
 * manifold/watertight diagnostics, and connected components.
 */

import JSZip from 'jszip';

const WELD_PRECISION = 1e4; // 0.0001 mm tolerance for vertex welding

function normalizeHexColor(rawColor, fallback = '#38bdf8') {
  if (!rawColor || typeof rawColor !== 'string') return fallback;
  const clean = rawColor.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{8}$/.test(clean)) return `#${clean.slice(1, 7).toLowerCase()}`;
  return fallback;
}

function computeTriangleNormal(ax, ay, az, bx, by, bz, cx, cy, cz) {
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return [0, 0, 1];
  return [nx / len, ny / len, nz / len];
}

function applyMatrix4ToPoint(x, y, z, m) {
  if (!m) return [x, y, z];
  return [
    m[0] * x + m[3] * y + m[6] * z + m[9],
    m[1] * x + m[4] * y + m[7] * z + m[10],
    m[2] * x + m[5] * y + m[8] * z + m[11]
  ];
}

function parseTransformAttr(attr) {
  if (!attr || typeof attr !== 'string') return null;
  const nums = attr.trim().split(/\s+/).map(Number);
  if (nums.length !== 12 || nums.some((n) => Number.isNaN(n))) return null;
  return nums;
}

/**
 * Lightweight XML attribute & tag parser fallback when DOMParser is unavailable (e.g. Node.js tests)
 */
function parseAttrs(attrString = '') {
  const attrs = {};
  const rx = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = rx.exec(attrString)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

function parse3mfXmlFallback(xmlText) {
  const baseMaterials = new Map();
  const baseGroupRx = /<basematerials\b([^>]*)>([\s\S]*?)<\/basematerials>/gi;
  let bgMatch;
  while ((bgMatch = baseGroupRx.exec(xmlText)) !== null) {
    const groupAttrs = parseAttrs(bgMatch[1]);
    const groupId = groupAttrs.id || '1';
    const items = [];
    const baseRx = /<base\b([^>]*)\/?>/gi;
    let bMatch;
    while ((bMatch = baseRx.exec(bgMatch[2])) !== null) {
      const bAttrs = parseAttrs(bMatch[1]);
      items.push({
        name: bAttrs.name || `Material_${items.length + 1}`,
        colorHex: normalizeHexColor(bAttrs.displaycolor, '#38bdf8')
      });
    }
    baseMaterials.set(groupId, items);
  }

  const objects = new Map();
  const objRx = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
  let objMatch;
  while ((objMatch = objRx.exec(xmlText)) !== null) {
    const oAttrs = parseAttrs(objMatch[1]);
    const objId = oAttrs.id;
    if (!objId) continue;
    const objName = oAttrs.name || `Object_${objId}`;
    const objPid = oAttrs.pid || '';
    const objPindex = oAttrs.pindex !== undefined ? Number(oAttrs.pindex) : 0;

    const verts = [];
    const vRx = /<vertex\b([^>]*)\/?>/gi;
    let vMatch;
    while ((vMatch = vRx.exec(objMatch[2])) !== null) {
      const va = parseAttrs(vMatch[1]);
      verts.push([Number(va.x || 0), Number(va.y || 0), Number(va.z || 0)]);
    }

    const tris = [];
    const tRx = /<triangle\b([^>]*)\/?>/gi;
    let tMatch;
    while ((tMatch = tRx.exec(objMatch[2])) !== null) {
      const ta = parseAttrs(tMatch[1]);
      tris.push({
        v1: Number(ta.v1),
        v2: Number(ta.v2),
        v3: Number(ta.v3),
        pid: ta.pid || objPid,
        p1: ta.p1 !== undefined ? Number(ta.p1) : objPindex
      });
    }

    if (verts.length > 0 && tris.length > 0) {
      objects.set(objId, { id: objId, name: objName, pid: objPid, pindex: objPindex, verts, tris });
    }
  }

  const buildItems = [];
  const itemRx = /<item\b([^>]*)\/?>/gi;
  let iMatch;
  while ((iMatch = itemRx.exec(xmlText)) !== null) {
    const ia = parseAttrs(iMatch[1]);
    if (ia.objectid) {
      buildItems.push({
        objectId: ia.objectid,
        transform: parseTransformAttr(ia.transform)
      });
    }
  }

  return { baseMaterials, objects, buildItems };
}

function parse3mfXml(xmlText) {
  if (typeof DOMParser === 'undefined') {
    return parse3mfXmlFallback(xmlText);
  }

  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    return parse3mfXmlFallback(xmlText);
  }

  const baseMaterials = new Map();
  doc.querySelectorAll('basematerials').forEach((bg) => {
    const gid = bg.getAttribute('id') || '1';
    const items = [];
    bg.querySelectorAll('base').forEach((b, idx) => {
      items.push({
        name: b.getAttribute('name') || `Material_${idx + 1}`,
        colorHex: normalizeHexColor(b.getAttribute('displaycolor'), '#38bdf8')
      });
    });
    baseMaterials.set(gid, items);
  });

  const objects = new Map();
  doc.querySelectorAll('object').forEach((objEl) => {
    const objId = objEl.getAttribute('id');
    if (!objId) return;
    const objName = objEl.getAttribute('name') || `Object_${objId}`;
    const objPid = objEl.getAttribute('pid') || '';
    const objPindexAttr = objEl.getAttribute('pindex');
    const objPindex = objPindexAttr !== null ? Number(objPindexAttr) : 0;

    const verts = [];
    objEl.querySelectorAll('vertices > vertex').forEach((vEl) => {
      verts.push([
        Number(vEl.getAttribute('x') || 0),
        Number(vEl.getAttribute('y') || 0),
        Number(vEl.getAttribute('z') || 0)
      ]);
    });

    const tris = [];
    objEl.querySelectorAll('triangles > triangle').forEach((tEl) => {
      const pid = tEl.getAttribute('pid') || objPid;
      const p1Attr = tEl.getAttribute('p1');
      tris.push({
        v1: Number(tEl.getAttribute('v1')),
        v2: Number(tEl.getAttribute('v2')),
        v3: Number(tEl.getAttribute('v3')),
        pid,
        p1: p1Attr !== null ? Number(p1Attr) : objPindex
      });
    });

    if (verts.length > 0 && tris.length > 0) {
      objects.set(objId, { id: objId, name: objName, pid: objPid, pindex: objPindex, verts, tris });
    }
  });

  const buildItems = [];
  doc.querySelectorAll('build > item').forEach((itemEl) => {
    const objectId = itemEl.getAttribute('objectid');
    if (objectId) {
      buildItems.push({
        objectId,
        transform: parseTransformAttr(itemEl.getAttribute('transform'))
      });
    }
  });

  return { baseMaterials, objects, buildItems };
}

/**
 * Welds triangle soup or raw indexed mesh, computes metrics & watertight/manifold status,
 * and optionally splits disconnected components.
 */
function buildBodyFromRawTriangles(rawTriangles, { id, name, colorHex = '#38bdf8' }) {
  const vertexMap = new Map();
  const uniqueVerts = [];
  const indices = new Uint32Array(rawTriangles.length * 3);
  const positions = new Float32Array(rawTriangles.length * 9);
  const normals = new Float32Array(rawTriangles.length * 3);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let signedVolume6 = 0;
  let areaMm2 = 0;

  const getWeldedIndex = (x, y, z) => {
    const key = `${Math.round(x * WELD_PRECISION)}_${Math.round(y * WELD_PRECISION)}_${Math.round(z * WELD_PRECISION)}`;
    let idx = vertexMap.get(key);
    if (idx === undefined) {
      idx = uniqueVerts.length / 3;
      vertexMap.set(key, idx);
      uniqueVerts.push(x, y, z);
    }
    return idx;
  };

  for (let t = 0; t < rawTriangles.length; t++) {
    const tri = rawTriangles[t];
    const [ax, ay, az] = tri.a;
    const [bx, by, bz] = tri.b;
    const [cx, cy, cz] = tri.c;

    const ia = getWeldedIndex(ax, ay, az);
    const ib = getWeldedIndex(bx, by, bz);
    const ic = getWeldedIndex(cx, cy, cz);

    indices[t * 3] = ia;
    indices[t * 3 + 1] = ib;
    indices[t * 3 + 2] = ic;

    const pBase = t * 9;
    positions[pBase] = ax; positions[pBase + 1] = ay; positions[pBase + 2] = az;
    positions[pBase + 3] = bx; positions[pBase + 4] = by; positions[pBase + 5] = bz;
    positions[pBase + 6] = cx; positions[pBase + 7] = cy; positions[pBase + 8] = cz;

    for (const [vx, vy, vz] of [tri.a, tri.b, tri.c]) {
      if (vx < minX) minX = vx;
      if (vy < minY) minY = vy;
      if (vz < minZ) minZ = vz;
      if (vx > maxX) maxX = vx;
      if (vy > maxY) maxY = vy;
      if (vz > maxZ) maxZ = vz;
    }

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const crossX = uy * vz - uz * vy;
    const crossY = uz * vx - ux * vz;
    const crossZ = ux * vy - uy * vx;
    const crossLen = Math.hypot(crossX, crossY, crossZ);
    areaMm2 += crossLen * 0.5;

    if (tri.normal && Math.hypot(tri.normal[0], tri.normal[1], tri.normal[2]) > 0.5) {
      const nl = Math.hypot(tri.normal[0], tri.normal[1], tri.normal[2]);
      normals[t * 3] = tri.normal[0] / nl;
      normals[t * 3 + 1] = tri.normal[1] / nl;
      normals[t * 3 + 2] = tri.normal[2] / nl;
    } else if (crossLen > 1e-12) {
      normals[t * 3] = crossX / crossLen;
      normals[t * 3 + 1] = crossY / crossLen;
      normals[t * 3 + 2] = crossZ / crossLen;
    } else {
      normals[t * 3] = 0;
      normals[t * 3 + 1] = 0;
      normals[t * 3 + 2] = 1;
    }

    // Signed volume contribution: v0 . (v1 x v2)
    signedVolume6 +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
  }

  // Edge manifold check on welded topology
  const edgeCounts = new Map();
  const directedEdges = new Set();
  let orientationConflicts = 0;

  for (let t = 0; t < rawTriangles.length; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i2 === i0) continue;

    const pairs = [[i0, i1], [i1, i2], [i2, i0]];
    for (const [u, v] of pairs) {
      const uKey = u < v ? `${u}_${v}` : `${v}_${u}`;
      edgeCounts.set(uKey, (edgeCounts.get(uKey) || 0) + 1);
      const dKey = `${u}->${v}`;
      if (directedEdges.has(dKey)) {
        orientationConflicts += 1;
      }
      directedEdges.add(dKey);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) openEdges += 1;
    else if (count > 2) nonManifoldEdges += 1;
  }

  const isManifold = openEdges === 0 && nonManifoldEdges === 0 && orientationConflicts === 0 && rawTriangles.length >= 4;

  const width = Number((maxX - minX).toFixed(4));
  const depth = Number((maxY - minY).toFixed(4));
  const height = Number((maxZ - minZ).toFixed(4));

  return {
    id,
    name,
    colorHex: normalizeHexColor(colorHex, '#38bdf8'),
    vertices: new Float32Array(uniqueVerts),
    indices,
    positions,
    normals,
    triangleCount: rawTriangles.length,
    vertexCount: uniqueVerts.length / 3,
    bounds: {
      minX: Number(minX.toFixed(4)),
      maxX: Number(maxX.toFixed(4)),
      minY: Number(minY.toFixed(4)),
      maxY: Number(maxY.toFixed(4)),
      minZ: Number(minZ.toFixed(4)),
      maxZ: Number(maxZ.toFixed(4)),
      width,
      depth,
      height
    },
    volumeMm3: Number(Math.abs(signedVolume6 / 6).toFixed(3)),
    areaMm2: Number(areaMm2.toFixed(3)),
    isManifold,
    openEdges,
    nonManifoldEdges
  };
}

/**
 * Splits a list of raw triangles into connected components via shared welded vertices.
 */
function splitConnectedTriangleGroups(rawTriangles) {
  if (rawTriangles.length === 0) return [];

  const vertToTris = new Map();
  const triKeys = rawTriangles.map((tri, idx) => {
    const keys = [tri.a, tri.b, tri.c].map(
      ([x, y, z]) => `${Math.round(x * WELD_PRECISION)}_${Math.round(y * WELD_PRECISION)}_${Math.round(z * WELD_PRECISION)}`
    );
    for (const k of keys) {
      let arr = vertToTris.get(k);
      if (!arr) {
        arr = [];
        vertToTris.set(k, arr);
      }
      arr.push(idx);
    }
    return keys;
  });

  const visited = new Uint8Array(rawTriangles.length);
  const groups = [];

  for (let start = 0; start < rawTriangles.length; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    const queue = [start];
    const comp = [];

    for (let q = 0; q < queue.length; q++) {
      const tIdx = queue[q];
      comp.push(rawTriangles[tIdx]);
      for (const vk of triKeys[tIdx]) {
        const neighbors = vertToTris.get(vk);
        if (!neighbors) continue;
        for (const nIdx of neighbors) {
          if (!visited[nIdx]) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }
    }

    groups.push(comp);
  }

  return groups;
}

export class MeshParserService {
  /**
   * Parses a browser File (.stl or .3mf)
   */
  async parseFile(file) {
    if (!file) {
      throw new Error('Nessun file selezionato.');
    }
    const buffer = await file.arrayBuffer();
    return this.parseBuffer(buffer, file.name);
  }

  /**
   * Parses an ArrayBuffer by file extension (.stl or .3mf)
   */
  async parseBuffer(arrayBuffer, fileName = 'mesh.stl') {
    if (!arrayBuffer || arrayBuffer.byteLength < 16) {
      throw new Error(`Il file "${fileName}" è vuoto o troppo piccolo per essere una mesh valida.`);
    }

    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.3mf')) {
      return await this.parse3mf(arrayBuffer, fileName);
    }
    if (lower.endsWith('.stl')) {
      return this.parseStl(arrayBuffer, fileName);
    }

    // Magic-byte sniffing: PK\x03\x04 => 3MF ZIP
    const head = new Uint8Array(arrayBuffer, 0, Math.min(4, arrayBuffer.byteLength));
    if (head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
      return await this.parse3mf(arrayBuffer, fileName);
    }
    return this.parseStl(arrayBuffer, fileName);
  }

  /**
   * Parses ASCII or Binary .STL into normalized bodies
   */
  parseStl(arrayBuffer, fileName = 'model.stl') {
    const view = new DataView(arrayBuffer);
    let isBinary = false;

    if (arrayBuffer.byteLength >= 84) {
      const triCount = view.getUint32(80, true);
      const expectedBinaryBytes = 84 + triCount * 50;
      if (triCount > 0 && expectedBinaryBytes === arrayBuffer.byteLength) {
        isBinary = true;
      }
    }

    const rawTriangles = isBinary
      ? this._readBinaryStlTriangles(view)
      : this._readAsciiStlTriangles(arrayBuffer);

    if (rawTriangles.length === 0) {
      throw new Error(`Nessun triangolo valido trovato nel file STL "${fileName}".`);
    }

    const baseName = fileName.replace(/\.(stl|3mf)$/i, '') || 'STL_Body';
    const connectedGroups = splitConnectedTriangleGroups(rawTriangles);
    const bodies = connectedGroups.map((groupTris, idx) =>
      buildBodyFromRawTriangles(groupTris, {
        id: `body_${idx + 1}`,
        name: connectedGroups.length === 1 ? baseName : `${baseName}_Part_${idx + 1}`,
        colorHex: '#38bdf8'
      })
    );

    return this._buildParsedResult(fileName, 'stl', bodies);
  }

  _readBinaryStlTriangles(view) {
    const triCount = view.getUint32(80, true);
    const triangles = new Array(triCount);
    let offset = 84;
    for (let i = 0; i < triCount; i++) {
      const nx = view.getFloat32(offset, true);
      const ny = view.getFloat32(offset + 4, true);
      const nz = view.getFloat32(offset + 8, true);
      const ax = view.getFloat32(offset + 12, true);
      const ay = view.getFloat32(offset + 16, true);
      const az = view.getFloat32(offset + 20, true);
      const bx = view.getFloat32(offset + 24, true);
      const by = view.getFloat32(offset + 28, true);
      const bz = view.getFloat32(offset + 32, true);
      const cx = view.getFloat32(offset + 36, true);
      const cy = view.getFloat32(offset + 40, true);
      const cz = view.getFloat32(offset + 44, true);
      triangles[i] = {
        a: [ax, ay, az],
        b: [bx, by, bz],
        c: [cx, cy, cz],
        normal: [nx, ny, nz]
      };
      offset += 50;
    }
    return triangles;
  }

  _readAsciiStlTriangles(arrayBuffer) {
    const text = new TextDecoder('utf-8').decode(arrayBuffer);
    if (!/facet\s+normal/i.test(text) || !/vertex\s+/i.test(text)) {
      throw new Error('Formato STL ASCII non riconosciuto o file corrotto.');
    }

    const triangles = [];
    const facetRx = /facet\s+normal\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)[\s\S]*?outer\s+loop([\s\S]*?)endloop[\s\S]*?endfacet/gi;
    const vertexRx = /vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/gi;
    let fMatch;

    while ((fMatch = facetRx.exec(text)) !== null) {
      const normal = [Number(fMatch[1]), Number(fMatch[2]), Number(fMatch[3])];
      const verts = [];
      vertexRx.lastIndex = 0;
      let vMatch;
      while ((vMatch = vertexRx.exec(fMatch[4])) !== null) {
        verts.push([Number(vMatch[1]), Number(vMatch[2]), Number(vMatch[3])]);
      }
      if (verts.length >= 3) {
        triangles.push({
          a: verts[0],
          b: verts[1],
          c: verts[2],
          normal
        });
      }
    }

    return triangles;
  }

  /**
   * Parses .3MF archive (3D/3dmodel.model), preserving basematerials colors, names & connected components
   */
  async parse3mf(arrayBuffer, fileName = 'model.3mf') {
    let zip;
    try {
      zip = await JSZip.loadAsync(arrayBuffer);
    } catch (err) {
      throw new Error(`Impossibile aprire l'archivio .3MF "${fileName}": ${err.message}`);
    }

    const modelEntry =
      zip.file('3D/3dmodel.model') ||
      zip.file(/^3d\/.*\.model$/i)?.[0] ||
      zip.file(/\.model$/i)?.[0];

    if (!modelEntry) {
      throw new Error(`File 3D/3dmodel.model non trovato all'interno del pacchetto .3MF "${fileName}".`);
    }

    const xmlText = await modelEntry.async('string');
    const { baseMaterials, objects, buildItems } = parse3mfXml(xmlText);

    if (objects.size === 0) {
      throw new Error(`Nessun oggetto mesh valido trovato nel file .3MF "${fileName}".`);
    }

    const itemsToProcess =
      buildItems.length > 0
        ? buildItems
        : Array.from(objects.keys()).map((id) => ({ objectId: id, transform: null }));

    const bodies = [];
    let bodyCounter = 0;

    for (const item of itemsToProcess) {
      const obj = objects.get(item.objectId);
      if (!obj) continue;

      const rawTriangles = [];
      const colorCounts = new Map();

      for (const tri of obj.tris) {
        const va = obj.verts[tri.v1];
        const vb = obj.verts[tri.v2];
        const vc = obj.verts[tri.v3];
        if (!va || !vb || !vc) continue;

        const a = applyMatrix4ToPoint(va[0], va[1], va[2], item.transform);
        const b = applyMatrix4ToPoint(vb[0], vb[1], vb[2], item.transform);
        const c = applyMatrix4ToPoint(vc[0], vc[1], vc[2], item.transform);
        const normal = computeTriangleNormal(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);

        let triColor = '#38bdf8';
        let matName = '';
        if (tri.pid && baseMaterials.has(tri.pid)) {
          const matList = baseMaterials.get(tri.pid);
          const mat = matList[tri.p1] || matList[0];
          if (mat) {
            triColor = mat.colorHex;
            matName = mat.name;
          }
        }
        colorCounts.set(triColor, (colorCounts.get(triColor) || 0) + 1);

        rawTriangles.push({ a, b, c, normal, colorHex: triColor, matName });
      }

      if (rawTriangles.length === 0) continue;

      const connectedGroups = splitConnectedTriangleGroups(rawTriangles);
      connectedGroups.forEach((groupTris, gIdx) => {
        bodyCounter += 1;
        // Dominant color / material in this connected component
        const localColors = new Map();
        let dominantMatName = '';
        for (const gt of groupTris) {
          localColors.set(gt.colorHex, (localColors.get(gt.colorHex) || 0) + 1);
          if (!dominantMatName && gt.matName) dominantMatName = gt.matName;
        }
        let dominantColor = '#38bdf8';
        let maxCount = -1;
        for (const [col, cnt] of localColors.entries()) {
          if (cnt > maxCount) {
            maxCount = cnt;
            dominantColor = col;
          }
        }

        const partName =
          connectedGroups.length === 1
            ? obj.name
            : `${obj.name}_Part_${gIdx + 1}`;

        const body = buildBodyFromRawTriangles(groupTris, {
          id: `body_${bodyCounter}`,
          name: partName,
          colorHex: dominantColor
        });
        body.materialName = dominantMatName || partName;
        bodies.push(body);
      });
    }

    if (bodies.length === 0) {
      throw new Error(`Nessuna geometria valida estratta dal file .3MF "${fileName}".`);
    }

    return this._buildParsedResult(fileName, '3mf', bodies);
  }

  _buildParsedResult(fileName, format, bodies) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let totalTriangles = 0;
    let totalVertices = 0;
    let volumeMm3 = 0;
    let areaMm2 = 0;
    let nonManifoldEdges = 0;
    let openEdges = 0;
    let isManifold = true;

    for (const b of bodies) {
      totalTriangles += b.triangleCount;
      totalVertices += b.vertexCount;
      volumeMm3 += b.volumeMm3;
      areaMm2 += b.areaMm2;
      nonManifoldEdges += b.nonManifoldEdges;
      openEdges += b.openEdges;
      if (!b.isManifold) isManifold = false;

      if (b.bounds.minX < minX) minX = b.bounds.minX;
      if (b.bounds.minY < minY) minY = b.bounds.minY;
      if (b.bounds.minZ < minZ) minZ = b.bounds.minZ;
      if (b.bounds.maxX > maxX) maxX = b.bounds.maxX;
      if (b.bounds.maxY > maxY) maxY = b.bounds.maxY;
      if (b.bounds.maxZ > maxZ) maxZ = b.bounds.maxZ;
    }

    return {
      fileName,
      format,
      bodies,
      summary: {
        bodyCount: bodies.length,
        totalTriangles,
        totalVertices,
        isManifold,
        openEdges,
        nonManifoldEdges,
        volumeMm3: Number(volumeMm3.toFixed(3)),
        areaMm2: Number(areaMm2.toFixed(3)),
        bounds: {
          minX: Number(minX.toFixed(4)),
          maxX: Number(maxX.toFixed(4)),
          minY: Number(minY.toFixed(4)),
          maxY: Number(maxY.toFixed(4)),
          minZ: Number(minZ.toFixed(4)),
          maxZ: Number(maxZ.toFixed(4)),
          width: Number((maxX - minX).toFixed(4)),
          depth: Number((maxY - minY).toFixed(4)),
          height: Number((maxZ - minZ).toFixed(4))
        }
      }
    };
  }
}

export const meshParserService = new MeshParserService();
