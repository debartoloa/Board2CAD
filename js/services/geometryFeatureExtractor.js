/**
 * Board2CAD — Geometry Feature Extractor (js/services/geometryFeatureExtractor.js)
 * Extracts structured CAD features from parsed STL/3MF meshes:
 *   - Global bounding dimensions (width X, depth Y, height Z)
 *   - Planar face clustering (normal + plane offset within configurable tolerance)
 *   - Outer polygon contours & inner hole loops
 *   - Cylindrical hole detection (center, diameter, axis, depth, through vs blind)
 *   - Corner fillet radius estimation
 *   - Offscreen 4-view orthographic/isometric rendering (Top, Front, Right, Iso)
 */

function vecDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vecCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function vecNorm(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function buildPlaneBasis(normal) {
  const n = vecNorm(normal);
  const up = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = vecNorm(vecCross(up, n));
  const v = vecNorm(vecCross(n, u));
  return { n, u, v };
}

function projectTo2D(pt, origin, u, v) {
  const dx = pt[0] - origin[0];
  const dy = pt[1] - origin[1];
  const dz = pt[2] - origin[2];
  return [dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]];
}

function polygonArea2D(pts2D) {
  let area = 0;
  for (let i = 0; i < pts2D.length; i++) {
    const [x1, y1] = pts2D[i];
    const [x2, y2] = pts2D[(i + 1) % pts2D.length];
    area += x1 * y2 - x2 * y1;
  }
  return area * 0.5;
}

/**
 * Removes collinear intermediate vertices from a closed 3D/2D loop
 */
function simplifyClosedLoop(vertexIndices, vertices, basis) {
  if (vertexIndices.length <= 3) return vertexIndices;
  const origin = [
    vertices[vertexIndices[0] * 3],
    vertices[vertexIndices[0] * 3 + 1],
    vertices[vertexIndices[0] * 3 + 2]
  ];
  const pts2D = vertexIndices.map((vi) =>
    projectTo2D(
      [vertices[vi * 3], vertices[vi * 3 + 1], vertices[vi * 3 + 2]],
      origin,
      basis.u,
      basis.v
    )
  );

  // If it looks like a curved/circular loop (many short edges), do not over-simplify
  if (vertexIndices.length >= 10) {
    let cx = 0, cy = 0;
    for (const [px, py] of pts2D) { cx += px; cy += py; }
    cx /= pts2D.length; cy /= pts2D.length;
    const radii = pts2D.map(([px, py]) => Math.hypot(px - cx, py - cy));
    const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
    const maxDev = Math.max(...radii.map((r) => Math.abs(r - meanR)));
    if (meanR > 0.2 && maxDev / meanR < 0.12) {
      return vertexIndices;
    }
  }

  const simplified = [];
  const n = vertexIndices.length;
  for (let i = 0; i < n; i++) {
    const prev = pts2D[(i - 1 + n) % n];
    const curr = pts2D[i];
    const next = pts2D[(i + 1) % n];
    const dx1 = curr[0] - prev[0];
    const dy1 = curr[1] - prev[1];
    const dx2 = next[0] - curr[0];
    const dy2 = next[1] - curr[1];
    const l1 = Math.hypot(dx1, dy1);
    const l2 = Math.hypot(dx2, dy2);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / (l1 * l2);
    if (cross > 1e-3) {
      simplified.push(vertexIndices[i]);
    }
  }
  return simplified.length >= 3 ? simplified : vertexIndices;
}

/**
 * Classifies a metric hole diameter to a standard fastener label if close
 */
function guessFastenerLabel(diameterMm) {
  const standards = [
    { d: 2.2, label: 'M2 passante' },
    { d: 2.7, label: 'M2.5 passante' },
    { d: 3.0, label: 'Foro Ø3.0 / M3' },
    { d: 3.2, label: 'M3 passante' },
    { d: 3.4, label: 'M3 largo' },
    { d: 4.3, label: 'M4 passante' },
    { d: 5.3, label: 'M5 passante' }
  ];
  for (const s of standards) {
    if (Math.abs(diameterMm - s.d) <= 0.18) return s.label;
  }
  return `Foro Ø${diameterMm.toFixed(1)} mm`;
}

export class GeometryFeatureExtractor {
  /**
   * Extracts structured CAD features from a parsed mesh
   */
  extractFeatures(parsedMesh, options = {}) {
    const {
      angleToleranceDeg = 3.5,
      planeToleranceMm = 0.05
    } = options;

    const cosTol = Math.cos((angleToleranceDeg * Math.PI) / 180);
    const bodyFeatures = [];
    const allHoles = [];
    let totalPlanarClusters = 0;

    for (const body of parsedMesh.bodies) {
      const bf = this._extractBodyFeatures(body, cosTol, planeToleranceMm);
      bodyFeatures.push(bf);
      totalPlanarClusters += bf.planarFaces.length;
      for (const h of bf.holes) {
        allHoles.push(h);
      }
    }

    // Aggregate corner fillet estimate from largest body's primary face
    const primaryBody = bodyFeatures.reduce(
      (best, cur) => (!best || cur.triangleCount > best.triangleCount ? cur : best),
      null
    );

    const b = parsedMesh.summary.bounds;
    return {
      fileName: parsedMesh.fileName,
      format: parsedMesh.format,
      dimensions: {
        width: Number(b.width.toFixed(1)),
        depth: Number(b.depth.toFixed(1)),
        height: Number(b.height.toFixed(1)),
        exact: {
          width: b.width,
          depth: b.depth,
          height: b.height
        }
      },
      summary: {
        bodyCount: parsedMesh.summary.bodyCount,
        totalTriangles: parsedMesh.summary.totalTriangles,
        isManifold: parsedMesh.summary.isManifold,
        openEdges: parsedMesh.summary.openEdges,
        nonManifoldEdges: parsedMesh.summary.nonManifoldEdges,
        volumeMm3: parsedMesh.summary.volumeMm3,
        areaMm2: parsedMesh.summary.areaMm2,
        planarFaceCount: totalPlanarClusters,
        holeCount: allHoles.length,
        estimatedCornerRadiusMm: primaryBody?.estimatedCornerRadiusMm ?? 0
      },
      holes: allHoles,
      bodies: bodyFeatures
    };
  }

  _extractBodyFeatures(body, cosTol, planeToleranceMm) {
    const { vertices, indices, normals, triangleCount } = body;

    // Build edge -> triangles adjacency for flood-fill planar clustering
    const edgeToTris = new Map();
    for (let t = 0; t < triangleCount; t++) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];
      for (const [u, v] of [[i0, i1], [i1, i2], [i2, i0]]) {
        const key = u < v ? `${u}_${v}` : `${v}_${u}`;
        let list = edgeToTris.get(key);
        if (!list) {
          list = [];
          edgeToTris.set(key, list);
        }
        list.push(t);
      }
    }

    const visited = new Uint8Array(triangleCount);
    const planarFaces = [];

    for (let start = 0; start < triangleCount; start++) {
      if (visited[start]) continue;

      const seedN = [normals[start * 3], normals[start * 3 + 1], normals[start * 3 + 2]];
      const v0i = indices[start * 3];
      const seedPt = [vertices[v0i * 3], vertices[v0i * 3 + 1], vertices[v0i * 3 + 2]];
      const seedD = vecDot(seedN, seedPt);

      visited[start] = 1;
      const clusterTris = [start];

      for (let q = 0; q < clusterTris.length; q++) {
        const cur = clusterTris[q];
        const c0 = indices[cur * 3];
        const c1 = indices[cur * 3 + 1];
        const c2 = indices[cur * 3 + 2];

        for (const [u, v] of [[c0, c1], [c1, c2], [c2, c0]]) {
          const key = u < v ? `${u}_${v}` : `${v}_${u}`;
          const neighbors = edgeToTris.get(key);
          if (!neighbors) continue;

          for (const nb of neighbors) {
            if (visited[nb]) continue;
            const nbN = [normals[nb * 3], normals[nb * 3 + 1], normals[nb * 3 + 2]];
            if (vecDot(seedN, nbN) < cosTol) continue;

            // Check all 3 vertices of neighbor lie within planeToleranceMm
            let coplanar = true;
            for (let k = 0; k < 3; k++) {
              const vi = indices[nb * 3 + k];
              const pt = [vertices[vi * 3], vertices[vi * 3 + 1], vertices[vi * 3 + 2]];
              if (Math.abs(vecDot(seedN, pt) - seedD) > planeToleranceMm) {
                coplanar = false;
                break;
              }
            }
            if (coplanar) {
              visited[nb] = 1;
              clusterTris.push(nb);
            }
          }
        }
      }

      // Extract boundary loops for this planar face cluster
      const clusterData = this._analyzePlanarCluster(clusterTris, seedN, vertices, indices);
      if (clusterData) {
        planarFaces.push(clusterData);
      }
    }

    // Detect circular holes from inner loops on axis-aligned planar faces
    const rawHoleLoops = [];
    for (const pf of planarFaces) {
      const axis = this._detectPrincipalAxis(pf.normal);
      if (!axis) continue;

      for (const innerLoop of pf.innerLoops) {
        const circle = this._fitCircleToLoop(innerLoop, vertices, pf.basis);
        if (circle) {
          rawHoleLoops.push({
            axis,
            normalSign: vecDot(pf.normal, axis === 'X' ? [1, 0, 0] : axis === 'Y' ? [0, 1, 0] : [0, 0, 1]) > 0 ? 1 : -1,
            faceId: pf.id,
            loopIndices: innerLoop,
            ...circle
          });
        }
      }
    }

    // Pair opposing coaxial holes to determine depth and through vs blind
    const holes = this._pairCoaxialHoles(rawHoleLoops, body.bounds);
    const estimatedCornerRadiusMm = this._estimatePrimaryCornerRadius(planarFaces, vertices);

    return {
      id: body.id,
      name: body.name,
      colorHex: body.colorHex,
      triangleCount: body.triangleCount,
      bounds: body.bounds,
      isManifold: body.isManifold,
      planarFaces,
      holes,
      estimatedCornerRadiusMm
    };
  }

  _analyzePlanarCluster(clusterTris, normal, vertices, indices) {
    // Boundary directed edges: edges appearing once inside the cluster
    const directedCount = new Map();
    let clusterArea = 0;

    for (const t of clusterTris) {
      const i0 = indices[t * 3];
      const i1 = indices[t * 3 + 1];
      const i2 = indices[t * 3 + 2];

      const ax = vertices[i0 * 3], ay = vertices[i0 * 3 + 1], az = vertices[i0 * 3 + 2];
      const bx = vertices[i1 * 3], by = vertices[i1 * 3 + 1], bz = vertices[i1 * 3 + 2];
      const cx = vertices[i2 * 3], cy = vertices[i2 * 3 + 1], cz = vertices[i2 * 3 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      clusterArea += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);

      for (const [u, v] of [[i0, i1], [i1, i2], [i2, i0]]) {
        const revKey = `${v}->${u}`;
        if (directedCount.has(revKey)) {
          directedCount.delete(revKey);
        } else {
          directedCount.set(`${u}->${v}`, [u, v]);
        }
      }
    }

    if (directedCount.size < 3) return null;

    // Chain directed boundary edges into closed loops
    const adj = new Map();
    for (const [u, v] of directedCount.values()) {
      let arr = adj.get(u);
      if (!arr) {
        arr = [];
        adj.set(u, arr);
      }
      arr.push(v);
    }

    const loops = [];
    const usedEdges = new Set();

    for (const [startU, startV] of directedCount.values()) {
      const startKey = `${startU}->${startV}`;
      if (usedEdges.has(startKey)) continue;

      const loop = [startU];
      usedEdges.add(startKey);
      let curr = startV;
      let guard = 0;

      while (curr !== startU && guard < 10000) {
        guard += 1;
        loop.push(curr);
        const nextCandidates = adj.get(curr) || [];
        let picked = null;
        for (const cand of nextCandidates) {
          const eKey = `${curr}->${cand}`;
          if (!usedEdges.has(eKey)) {
            usedEdges.add(eKey);
            picked = cand;
            break;
          }
        }
        if (picked === null) break;
        curr = picked;
      }

      if (loop.length >= 3 && curr === startU) {
        loops.push(loop);
      }
    }

    if (loops.length === 0) return null;

    const basis = buildPlaneBasis(normal);
    const originIdx = loops[0][0];
    const origin = [vertices[originIdx * 3], vertices[originIdx * 3 + 1], vertices[originIdx * 3 + 2]];

    // Classify outer loop (max |area|) vs inner loops (holes)
    const loopAreas = loops.map((lp) => {
      const pts2D = lp.map((vi) =>
        projectTo2D([vertices[vi * 3], vertices[vi * 3 + 1], vertices[vi * 3 + 2]], origin, basis.u, basis.v)
      );
      return polygonArea2D(pts2D);
    });

    let outerIdx = 0;
    let maxAbsArea = -1;
    for (let i = 0; i < loopAreas.length; i++) {
      if (Math.abs(loopAreas[i]) > maxAbsArea) {
        maxAbsArea = Math.abs(loopAreas[i]);
        outerIdx = i;
      }
    }

    const outerLoop = simplifyClosedLoop(loops[outerIdx], vertices, basis);
    const innerLoops = loops
      .filter((_, i) => i !== outerIdx)
      .map((lp) => simplifyClosedLoop(lp, vertices, basis));

    return {
      id: `face_${clusterTris[0]}`,
      normal: basis.n,
      origin,
      basis,
      areaMm2: Number(clusterArea.toFixed(3)),
      triangleIndices: clusterTris,
      outerLoop,
      innerLoops
    };
  }

  _detectPrincipalAxis(normal) {
    if (Math.abs(normal[2]) > 0.98) return 'Z';
    if (Math.abs(normal[1]) > 0.98) return 'Y';
    if (Math.abs(normal[0]) > 0.98) return 'X';
    return null;
  }

  _fitCircleToLoop(loopIndices, vertices, basis) {
    if (!loopIndices || loopIndices.length < 6) return null;

    const pts3D = loopIndices.map((vi) => [
      vertices[vi * 3],
      vertices[vi * 3 + 1],
      vertices[vi * 3 + 2]
    ]);

    let cx = 0, cy = 0, cz = 0;
    for (const [x, y, z] of pts3D) {
      cx += x; cy += y; cz += z;
    }
    cx /= pts3D.length;
    cy /= pts3D.length;
    cz /= pts3D.length;

    const center3D = [cx, cy, cz];
    const pts2D = pts3D.map((p) => projectTo2D(p, center3D, basis.u, basis.v));
    const radii = pts2D.map(([u, v]) => Math.hypot(u, v));
    const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
    if (meanR < 0.2) return null;

    const maxDev = Math.max(...radii.map((r) => Math.abs(r - meanR)));
    if (maxDev / meanR > 0.08 && maxDev > 0.25) {
      return null;
    }

    return {
      cx: Number(cx.toFixed(3)),
      cy: Number(cy.toFixed(3)),
      cz: Number(cz.toFixed(3)),
      radius: Number(meanR.toFixed(3)),
      diameter: Number((meanR * 2).toFixed(2))
    };
  }

  _pairCoaxialHoles(rawHoleLoops, bounds) {
    const used = new Set();
    const holes = [];

    for (let i = 0; i < rawHoleLoops.length; i++) {
      if (used.has(i)) continue;
      const a = rawHoleLoops[i];
      let partnerIdx = -1;

      for (let j = i + 1; j < rawHoleLoops.length; j++) {
        if (used.has(j)) continue;
        const b = rawHoleLoops[j];
        if (a.axis !== b.axis || a.normalSign === b.normalSign) continue;
        if (Math.abs(a.radius - b.radius) > 0.15) continue;

        const radialDiff =
          a.axis === 'Z'
            ? Math.hypot(a.cx - b.cx, a.cy - b.cy)
            : a.axis === 'Y'
              ? Math.hypot(a.cx - b.cx, a.cz - b.cz)
              : Math.hypot(a.cy - b.cy, a.cz - b.cz);

        if (radialDiff <= 0.2) {
          partnerIdx = j;
          break;
        }
      }

      used.add(i);
      const holeIdx = holes.length + 1;

      if (partnerIdx !== -1) {
        used.add(partnerIdx);
        const b = rawHoleLoops[partnerIdx];
        const depth =
          a.axis === 'Z'
            ? Math.abs(a.cz - b.cz)
            : a.axis === 'Y'
              ? Math.abs(a.cy - b.cy)
              : Math.abs(a.cx - b.cx);

        const fullSpan =
          a.axis === 'Z' ? bounds.height : a.axis === 'Y' ? bounds.depth : bounds.width;

        holes.push({
          id: `hole_${holeIdx}`,
          axis: a.axis,
          cx: a.cx,
          cy: a.cy,
          cz: Number(((a.cz + b.cz) * 0.5).toFixed(3)),
          zMin: Number(Math.min(a.cz, b.cz).toFixed(3)),
          zMax: Number(Math.max(a.cz, b.cz).toFixed(3)),
          radius: a.radius,
          diameter: a.diameter,
          depth: Number(depth.toFixed(2)),
          through: Math.abs(depth - fullSpan) <= 0.25,
          label: guessFastenerLabel(a.diameter),
          topFaceId: a.normalSign > 0 ? a.faceId : b.faceId,
          bottomFaceId: a.normalSign > 0 ? b.faceId : a.faceId
        });
      } else {
        const defaultDepth =
          a.axis === 'Z' ? bounds.height : a.axis === 'Y' ? bounds.depth : bounds.width;
        holes.push({
          id: `hole_${holeIdx}`,
          axis: a.axis,
          cx: a.cx,
          cy: a.cy,
          cz: a.cz,
          zMin: a.cz,
          zMax: a.cz,
          radius: a.radius,
          diameter: a.diameter,
          depth: Number(defaultDepth.toFixed(2)),
          through: false,
          label: guessFastenerLabel(a.diameter),
          topFaceId: a.faceId,
          bottomFaceId: null
        });
      }
    }

    return holes;
  }

  _estimatePrimaryCornerRadius(planarFaces, vertices) {
    // Inspect largest Z-aligned face's outer contour for fillet vertex clusters
    const zFaces = planarFaces
      .filter((pf) => Math.abs(pf.normal[2]) > 0.98)
      .sort((a, b) => b.areaMm2 - a.areaMm2);

    if (zFaces.length === 0) return 0;
    const outer = zFaces[0].outerLoop;
    if (!outer || outer.length < 8) return 0;

    const pts = outer.map((vi) => [vertices[vi * 3], vertices[vi * 3 + 1]]);
    const shortEdgeRadii = [];

    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[(i - 1 + pts.length) % pts.length];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % pts.length];
      const l1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const l2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      if (l1 > 0.1 && l1 < 3.0 && l2 > 0.1 && l2 < 3.0) {
        // Estimate circle radius passing through p0, p1, p2
        const ax = p0[0], ay = p0[1];
        const bx = p1[0], by = p1[1];
        const cx = p2[0], cy = p2[1];
        const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
        if (Math.abs(d) > 1e-6) {
          const ux =
            ((ax * ax + ay * ay) * (by - cy) +
              (bx * bx + by * by) * (cy - ay) +
              (cx * cx + cy * cy) * (ay - by)) /
            d;
          const uy =
            ((ax * ax + ay * ay) * (cx - bx) +
              (bx * bx + by * by) * (ax - cx) +
              (cx * cx + cy * cy) * (bx - ax)) /
            d;
          const r = Math.hypot(ax - ux, ay - uy);
          if (r >= 0.3 && r <= 20.0) {
            shortEdgeRadii.push(r);
          }
        }
      }
    }

    if (shortEdgeRadii.length === 0) return 0;
    shortEdgeRadii.sort((a, b) => a - b);
    const median = shortEdgeRadii[Math.floor(shortEdgeRadii.length / 2)];
    return Number(median.toFixed(1));
  }

  /**
   * Renders 4 offscreen orthographic/isometric views (Top, Front, Right, Iso) on Canvas 2D
   * without consuming WebGL contexts. Returns [{ id, label, dataUrl }].
   */
  renderMultiProjectionViews(parsedMesh, size = 360) {
    if (typeof document === 'undefined') {
      return [];
    }

    const bounds = parsedMesh.summary.bounds;
    const cx = (bounds.minX + bounds.maxX) * 0.5;
    const cy = (bounds.minY + bounds.maxY) * 0.5;
    const cz = (bounds.minZ + bounds.maxZ) * 0.5;
    const maxSpan = Math.max(bounds.width, bounds.depth, bounds.height, 10);

    const views = [
      {
        id: 'top',
        label: 'TOP (XY)',
        project: (x, y, z) => [x - cx, -(y - cy), z - cz]
      },
      {
        id: 'front',
        label: 'FRONT (XZ)',
        project: (x, y, z) => [x - cx, -(z - cz), -(y - cy)]
      },
      {
        id: 'right',
        label: 'RIGHT (YZ)',
        project: (x, y, z) => [y - cy, -(z - cz), x - cx]
      },
      {
        id: 'iso',
        label: 'ISO 3D',
        project: (x, y, z) => {
          const dx = x - cx;
          const dy = y - cy;
          const dz = z - cz;
          const cosA = Math.cos(Math.PI / 4);
          const sinA = Math.sin(Math.PI / 4);
          const rx = dx * cosA - dy * sinA;
          const ry = dx * sinA + dy * cosA;
          const tilt = 0.58;
          const py = ry * tilt - dz * 0.82;
          const pz = ry * 0.82 + dz * tilt;
          return [rx, py, pz];
        }
      }
    ];

    const scale = (size * 0.68) / maxSpan;
    const half = size * 0.5;
    const lightDir = vecNorm([0.4, -0.5, 0.8]);

    return views.map((view) => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');

      // Dark CAD blueprint background
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, size, size);

      // Subtle grid
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.1)';
      ctx.lineWidth = 1;
      for (let g = 0; g <= size; g += size / 8) {
        ctx.beginPath(); ctx.moveTo(g, 0); ctx.lineTo(g, size); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, g); ctx.lineTo(size, g); ctx.stroke();
      }

      // Collect & depth-sort triangles (decimate if ultra-dense for fast canvas preview)
      const trisToDraw = [];
      for (const body of parsedMesh.bodies) {
        const stride = body.triangleCount > 12000 ? Math.ceil(body.triangleCount / 12000) : 1;
        const pos = body.positions;
        const norm = body.normals;
        const baseColor = body.colorHex || '#38bdf8';
        const rBase = parseInt(baseColor.slice(1, 3), 16) || 56;
        const gBase = parseInt(baseColor.slice(3, 5), 16) || 189;
        const bBase = parseInt(baseColor.slice(5, 7), 16) || 248;

        for (let t = 0; t < body.triangleCount; t += stride) {
          const p = t * 9;
          const p0 = view.project(pos[p], pos[p + 1], pos[p + 2]);
          const p1 = view.project(pos[p + 3], pos[p + 4], pos[p + 5]);
          const p2 = view.project(pos[p + 6], pos[p + 7], pos[p + 8]);

          const nx = norm[t * 3], ny = norm[t * 3 + 1], nz = norm[t * 3 + 2];
          const shade = 0.45 + 0.55 * Math.max(0, Math.abs(nx * lightDir[0] + ny * lightDir[1] + nz * lightDir[2]));
          const zAvg = (p0[2] + p1[2] + p2[2]) / 3;

          trisToDraw.push({
            x0: half + p0[0] * scale, y0: half + p0[1] * scale,
            x1: half + p1[0] * scale, y1: half + p1[1] * scale,
            x2: half + p2[0] * scale, y2: half + p2[1] * scale,
            zAvg,
            fill: `rgb(${Math.round(rBase * shade)}, ${Math.round(gBase * shade)}, ${Math.round(bBase * shade)})`
          });
        }
      }

      trisToDraw.sort((a, b) => a.zAvg - b.zAvg);

      for (const tr of trisToDraw) {
        ctx.beginPath();
        ctx.moveTo(tr.x0, tr.y0);
        ctx.lineTo(tr.x1, tr.y1);
        ctx.lineTo(tr.x2, tr.y2);
        ctx.closePath();
        ctx.fillStyle = tr.fill;
        ctx.fill();
      }

      // Label badge
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.fillRect(8, 8, 108, 24);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
      ctx.strokeRect(8, 8, 108, 24);
      ctx.fillStyle = '#38bdf8';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(view.label, 16, 24);

      return {
        id: view.id,
        label: view.label,
        dataUrl: canvas.toDataURL('image/jpeg', 0.85)
      };
    });
  }
}

export const geometryFeatureExtractor = new GeometryFeatureExtractor();
