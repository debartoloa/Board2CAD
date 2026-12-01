/**
 * Board2CAD — ISO 10303-21 STEP AP214 B-Rep Exporter (js/services/stepBrepExporter.js)
 * Pure Vanilla JS generator producing clean AP214 (AUTOMOTIVE_DESIGN) B-Rep solids:
 *   - MANIFOLD_SOLID_BREP + CLOSED_SHELL per body
 *   - Analytical PLANE, CYLINDRICAL_SURFACE, CIRCLE, and LINE entities
 *   - Merged coplanar faces (outer contour + inner circular hole bounds)
 *   - Preserved 3MF body names and COLOUR_RGB / STYLED_ITEM presentation styles
 */

function fmtNum(n) {
  const v = Math.abs(n) < 1e-9 ? 0 : n;
  return Number(v.toFixed(6)).toString();
}

function sanitizeStepStr(str = '') {
  return String(str || 'Body')
    .replace(/['\\]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .slice(0, 64);
}

function hexToRgb01(hex = '#38bdf8') {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#38bdf8';
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  return [Number(r.toFixed(4)), Number(g.toFixed(4)), Number(b.toFixed(4))];
}

function pickRefDirection(normal) {
  const [nx, ny, nz] = normal;
  const cand = Math.abs(nz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  // ref = normalize(cand - dot(cand, n)*n)
  const d = cand[0] * nx + cand[1] * ny + cand[2] * nz;
  const rx = cand[0] - d * nx;
  const ry = cand[1] - d * ny;
  const rz = cand[2] - d * nz;
  const l = Math.hypot(rx, ry, rz) || 1;
  return [rx / l, ry / l, rz / l];
}

export class StepBrepExporter {
  /**
   * Exports parsedMesh + extracted features into ISO 10303-21 AP214 STEP text
   */
  exportToStep(parsedMesh, features, options = {}) {
    const lines = [];
    let nextId = 1;

    const add = (entityStr) => {
      const id = nextId++;
      lines.push(`#${id}=${entityStr};`);
      return `#${id}`;
    };

    const baseName = sanitizeStepStr(
      (options.baseName || parsedMesh.fileName || 'board2cad_model').replace(/\.(stl|3mf)$/i, '')
    );
    const outFileName = `${baseName}_converted.step`;
    const timestamp = new Date().toISOString().replace(/\.\d+Z$/, '');

    // 1. Geometric & Unit Context (explicit refs)
    const lenUnit = add(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
    const angUnit = add(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
    const solUnit = add(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
    const uncert = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),${lenUnit},'distance_accuracy_value','confusion accuracy')`);
    const geomCtx = add(
      `(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncert}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${lenUnit},${angUnit},${solUnit}))REPRESENTATION_CONTEXT('${baseName}','3D'))`
    );

    const worldOrigin = add(`CARTESIAN_POINT('',(0.,0.,0.))`);
    const worldZ = add(`DIRECTION('',(0.,0.,1.))`);
    const worldX = add(`DIRECTION('',(1.,0.,0.))`);
    const worldPlacement = add(`AXIS2_PLACEMENT_3D('',${worldOrigin},${worldZ},${worldX})`);

    // 2. Product Definition Hierarchy (AP214)
    const appCtx = add(`APPLICATION_CONTEXT('automotive design')`);
    add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${appCtx})`);
    const prodCtx = add(`PRODUCT_CONTEXT('',${appCtx},'mechanical')`);
    const product = add(`PRODUCT('${baseName}','${baseName}','Board2CAD B-Rep Export',(${prodCtx}))`);
    const prodForm = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
    const defCtx = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${appCtx},'design')`);
    const prodDef = add(`PRODUCT_DEFINITION('design','',${prodForm},${defCtx})`);
    const prodShape = add(`PRODUCT_DEFINITION_SHAPE('','',${prodDef})`);

    const stats = {
      bodyCount: 0,
      totalFaces: 0,
      analyticPlanes: 0,
      cylindricalSurfaces: 0,
      circularEdges: 0,
      linearEdges: 0
    };

    const solidRefs = [];

    // Helper caches per export to keep STEP compact
    const ptCache = new Map();
    const dirCache = new Map();
    const vertCache = new Map();

    const getPoint = (x, y, z) => {
      const key = `${fmtNum(x)},${fmtNum(y)},${fmtNum(z)}`;
      let ref = ptCache.get(key);
      if (!ref) {
        ref = add(`CARTESIAN_POINT('',(${fmtNum(x)},${fmtNum(y)},${fmtNum(z)}))`);
        ptCache.set(key, ref);
      }
      return ref;
    };

    const getDir = (dx, dy, dz) => {
      const len = Math.hypot(dx, dy, dz) || 1;
      const nx = dx / len, ny = dy / len, nz = dz / len;
      const key = `${fmtNum(nx)},${fmtNum(ny)},${fmtNum(nz)}`;
      let ref = dirCache.get(key);
      if (!ref) {
        ref = add(`DIRECTION('',(${fmtNum(nx)},${fmtNum(ny)},${fmtNum(nz)}))`);
        dirCache.set(key, ref);
      }
      return ref;
    };

    const getVertex = (x, y, z) => {
      const key = `${fmtNum(x)},${fmtNum(y)},${fmtNum(z)}`;
      let ref = vertCache.get(key);
      if (!ref) {
        const ptRef = getPoint(x, y, z);
        ref = add(`VERTEX_POINT('',${ptRef})`);
        vertCache.set(key, ref);
      }
      return ref;
    };

    const buildLineEdge = (p1, p2) => {
      const v1 = getVertex(p1[0], p1[1], p1[2]);
      const v2 = getVertex(p2[0], p2[1], p2[2]);
      const dx = p2[0] - p1[0], dy = p2[1] - p1[1], dz = p2[2] - p1[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      const dirRef = getDir(dx, dy, dz);
      const vecRef = add(`VECTOR('',${dirRef},${fmtNum(len)})`);
      const ptRef = getPoint(p1[0], p1[1], p1[2]);
      const lineRef = add(`LINE('',${ptRef},${vecRef})`);
      const edgeCurve = add(`EDGE_CURVE('',${v1},${v2},${lineRef},.T.)`);
      stats.linearEdges += 1;
      return add(`ORIENTED_EDGE('',*,*,${edgeCurve},.T.)`);
    };

    const buildCircleEdge = (cx, cy, cz, axis, radius) => {
      const normal = axis === 'X' ? [1, 0, 0] : axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
      const refDir = pickRefDirection(normal);
      const cPt = getPoint(cx, cy, cz);
      const nDir = getDir(normal[0], normal[1], normal[2]);
      const rDir = getDir(refDir[0], refDir[1], refDir[2]);
      const axisPlace = add(`AXIS2_PLACEMENT_3D('',${cPt},${nDir},${rDir})`);
      const circleRef = add(`CIRCLE('',${axisPlace},${fmtNum(radius)})`);
      // Seam vertex on circle at +refDir * radius
      const seamPt = [
        cx + refDir[0] * radius,
        cy + refDir[1] * radius,
        cz + refDir[2] * radius
      ];
      const seamVert = getVertex(seamPt[0], seamPt[1], seamPt[2]);
      const edgeCurve = add(`EDGE_CURVE('',${seamVert},${seamVert},${circleRef},.T.)`);
      stats.circularEdges += 1;
      return {
        orientedEdge: add(`ORIENTED_EDGE('',*,*,${edgeCurve},.T.)`),
        seamVert,
        axisPlace
      };
    };

    // 3. Build each solid body
    for (let bIdx = 0; bIdx < parsedMesh.bodies.length; bIdx++) {
      const body = parsedMesh.bodies[bIdx];
      const bFeat = features?.bodies?.[bIdx];
      const bodyName = sanitizeStepStr(body.name || `Body_${bIdx + 1}`);
      const shellFaces = [];

      // Collect through-holes by axis to replace faceted cylinder wall clusters with true CYLINDRICAL_SURFACE
      const bodyHoles = bFeat?.holes || [];
      const holeVertsByAxis = { X: new Set(), Y: new Set(), Z: new Set() };
      for (const h of bodyHoles) {
        if (h.through && h.topFaceId && h.bottomFaceId) {
          const targetSet = holeVertsByAxis[h.axis] || holeVertsByAxis.Z;
          for (const pf of bFeat.planarFaces) {
            if (pf.id === h.topFaceId || pf.id === h.bottomFaceId) {
              for (const lp of pf.innerLoops) {
                for (const vi of lp) {
                  targetSet.add(vi);
                }
              }
            }
          }
        }
      }

      if (bFeat && bFeat.planarFaces.length > 0) {
        // Emit merged planar faces
        for (const pf of bFeat.planarFaces) {
          // Skip cylinder-wall facet strips belonging purely to a through-hole along its axis
          const isCylinderFacetStrip =
            pf.areaMm2 > 0 &&
            pf.outerLoop.length <= 6 &&
            ((Math.abs(pf.normal[2]) < 0.15 && pf.outerLoop.every((vi) => holeVertsByAxis.Z.has(vi))) ||
              (Math.abs(pf.normal[1]) < 0.15 && pf.outerLoop.every((vi) => holeVertsByAxis.Y.has(vi))) ||
              (Math.abs(pf.normal[0]) < 0.15 && pf.outerLoop.every((vi) => holeVertsByAxis.X.has(vi))));
          if (isCylinderFacetStrip) {
            continue;
          }

          const refDir = pickRefDirection(pf.normal);
          const pOrigin = getPoint(pf.origin[0], pf.origin[1], pf.origin[2]);
          const pNorm = getDir(pf.normal[0], pf.normal[1], pf.normal[2]);
          const pRef = getDir(refDir[0], refDir[1], refDir[2]);
          const planePlace = add(`AXIS2_PLACEMENT_3D('',${pOrigin},${pNorm},${pRef})`);
          const planeSurf = add(`PLANE('',${planePlace})`);

          // Outer loop
          const outerEdges = [];
          for (let k = 0; k < pf.outerLoop.length; k++) {
            const vi1 = pf.outerLoop[k];
            const vi2 = pf.outerLoop[(k + 1) % pf.outerLoop.length];
            const p1 = [body.vertices[vi1 * 3], body.vertices[vi1 * 3 + 1], body.vertices[vi1 * 3 + 2]];
            const p2 = [body.vertices[vi2 * 3], body.vertices[vi2 * 3 + 1], body.vertices[vi2 * 3 + 2]];
            outerEdges.push(buildLineEdge(p1, p2));
          }
          const outerEdgeLoop = add(`EDGE_LOOP('',(${outerEdges.join(',')}))`);
          const faceOuterBound = add(`FACE_OUTER_BOUND('',${outerEdgeLoop},.T.)`);
          const faceBounds = [faceOuterBound];

          // Inner hole loops: use analytic CIRCLE for matched holes, and polyline LINEs for other cutouts
          const faceHoles = bodyHoles.filter((h) => h.topFaceId === pf.id || h.bottomFaceId === pf.id);
          const matchedHoleIds = new Set();

          for (const lp of pf.innerLoops) {
            let lcx = 0, lcy = 0, lcz = 0;
            for (const vi of lp) {
              lcx += body.vertices[vi * 3];
              lcy += body.vertices[vi * 3 + 1];
              lcz += body.vertices[vi * 3 + 2];
            }
            lcx /= lp.length;
            lcy /= lp.length;
            lcz /= lp.length;

            const matchedHole = faceHoles.find((h) => {
              if (matchedHoleIds.has(h.id)) return false;
              const d =
                h.axis === 'Z'
                  ? Math.hypot(lcx - h.cx, lcy - h.cy)
                  : h.axis === 'Y'
                    ? Math.hypot(lcx - h.cx, lcz - h.cz)
                    : Math.hypot(lcy - h.cy, lcz - h.cz);
              return d <= 0.25;
            });

            if (matchedHole) {
              matchedHoleIds.add(matchedHole.id);
              const axisPos = matchedHole.topFaceId === pf.id ? matchedHole.zMax : matchedHole.zMin;
              const cx = matchedHole.axis === 'X' ? axisPos : matchedHole.cx;
              const cy = matchedHole.axis === 'Y' ? axisPos : matchedHole.cy;
              const cz = matchedHole.axis === 'Z' ? axisPos : matchedHole.cz;
              const cInfo = buildCircleEdge(cx, cy, cz, matchedHole.axis, matchedHole.radius);
              const holeLoop = add(`EDGE_LOOP('',(${cInfo.orientedEdge}))`);
              faceBounds.push(add(`FACE_BOUND('',${holeLoop},.T.)`));
            } else {
              const innerEdges = [];
              for (let k = 0; k < lp.length; k++) {
                const vi1 = lp[k];
                const vi2 = lp[(k + 1) % lp.length];
                const p1 = [body.vertices[vi1 * 3], body.vertices[vi1 * 3 + 1], body.vertices[vi1 * 3 + 2]];
                const p2 = [body.vertices[vi2 * 3], body.vertices[vi2 * 3 + 1], body.vertices[vi2 * 3 + 2]];
                innerEdges.push(buildLineEdge(p1, p2));
              }
              const innerLoopRef = add(`EDGE_LOOP('',(${innerEdges.join(',')}))`);
              faceBounds.push(add(`FACE_BOUND('',${innerLoopRef},.T.)`));
            }
          }

          shellFaces.push(add(`ADVANCED_FACE('',(${faceBounds.join(',')}),${planeSurf},.T.)`));
          stats.analyticPlanes += 1;
          stats.totalFaces += 1;
        }

        // Emit analytical CYLINDRICAL_SURFACE faces for detected through-holes
        for (const h of bodyHoles) {
          if (!h.through || !h.topFaceId || !h.bottomFaceId) continue;
          const axisVec = h.axis === 'X' ? [1, 0, 0] : h.axis === 'Y' ? [0, 1, 0] : [0, 0, 1];
          const refDir = pickRefDirection(axisVec);
          const baseCenter =
            h.axis === 'Z'
              ? [h.cx, h.cy, h.zMin]
              : h.axis === 'Y'
                ? [h.cx, h.zMin, h.cz]
                : [h.zMin, h.cy, h.cz];
          const topCenter =
            h.axis === 'Z'
              ? [h.cx, h.cy, h.zMax]
              : h.axis === 'Y'
                ? [h.cx, h.zMax, h.cz]
                : [h.zMax, h.cy, h.cz];

          const cylOrigin = getPoint(baseCenter[0], baseCenter[1], baseCenter[2]);
          const cylAxis = getDir(axisVec[0], axisVec[1], axisVec[2]);
          const cylRef = getDir(refDir[0], refDir[1], refDir[2]);
          const cylPlace = add(`AXIS2_PLACEMENT_3D('',${cylOrigin},${cylAxis},${cylRef})`);
          const cylSurf = add(`CYLINDRICAL_SURFACE('',${cylPlace},${fmtNum(h.radius)})`);

          const botCircle = buildCircleEdge(baseCenter[0], baseCenter[1], baseCenter[2], h.axis, h.radius);
          const topCircle = buildCircleEdge(topCenter[0], topCenter[1], topCenter[2], h.axis, h.radius);

          const loop1 = add(`EDGE_LOOP('',(${botCircle.orientedEdge}))`);
          const loop2 = add(`EDGE_LOOP('',(${topCircle.orientedEdge}))`);
          const b1 = add(`FACE_BOUND('',${loop1},.T.)`);
          const b2 = add(`FACE_BOUND('',${loop2},.T.)`);

          shellFaces.push(add(`ADVANCED_FACE('',(${b1},${b2}),${cylSurf},.F.)`));
          stats.cylindricalSurfaces += 1;
          stats.totalFaces += 1;
        }
      } else {
        // Fallback: per-triangle planar faces
        for (let t = 0; t < body.triangleCount; t++) {
          const p = t * 9;
          const p0 = [body.positions[p], body.positions[p + 1], body.positions[p + 2]];
          const p1 = [body.positions[p + 3], body.positions[p + 4], body.positions[p + 5]];
          const p2 = [body.positions[p + 6], body.positions[p + 7], body.positions[p + 8]];
          const n = [body.normals[t * 3], body.normals[t * 3 + 1], body.normals[t * 3 + 2]];
          const refDir = pickRefDirection(n);
          const pl = add(
            `AXIS2_PLACEMENT_3D('',${getPoint(p0[0], p0[1], p0[2])},${getDir(n[0], n[1], n[2])},${getDir(refDir[0], refDir[1], refDir[2])})`
          );
          const surf = add(`PLANE('',${pl})`);
          const e1 = buildLineEdge(p0, p1);
          const e2 = buildLineEdge(p1, p2);
          const e3 = buildLineEdge(p2, p0);
          const el = add(`EDGE_LOOP('',(${e1},${e2},${e3}))`);
          const fb = add(`FACE_OUTER_BOUND('',${el},.T.)`);
          shellFaces.push(add(`ADVANCED_FACE('',(${fb}),${surf},.T.)`));
          stats.analyticPlanes += 1;
          stats.totalFaces += 1;
        }
      }

      const closedShell = add(`CLOSED_SHELL('',(${shellFaces.join(',')}))`);
      const solidBrep = add(`MANIFOLD_SOLID_BREP('${bodyName}',${closedShell})`);
      solidRefs.push(solidBrep);
      stats.bodyCount += 1;

      // Preserve RGB Color & Material Name from 3MF/STL
      const [r, g, b] = hexToRgb01(body.colorHex);
      const colName = sanitizeStepStr(body.materialName || bodyName);
      const rgbRef = add(`COLOUR_RGB('${colName}',${fmtNum(r)},${fmtNum(g)},${fmtNum(b)})`);
      const fillCol = add(`FILL_AREA_STYLE_COLOUR('',${rgbRef})`);
      const fillStyle = add(`FILL_AREA_STYLE('',(${fillCol}))`);
      const surfFill = add(`SURFACE_STYLE_FILL_AREA(${fillStyle})`);
      const surfUsage = add(`SURFACE_STYLE_USAGE(.BOTH.,${surfFill})`);
      const presStyle = add(`PRESENTATION_STYLE_ASSIGNMENT((${surfUsage}))`);
      add(`STYLED_ITEM('',(${presStyle}),${solidBrep})`);
    }

    const brepRep = add(
      `ADVANCED_BREP_SHAPE_REPRESENTATION('${baseName}',(${[worldPlacement, ...solidRefs].join(',')}),${geomCtx})`
    );
    add(`SHAPE_DEFINITION_REPRESENTATION(${prodShape},${brepRep})`);

    const stepText = [
      'ISO-10303-21;',
      'HEADER;',
      `FILE_DESCRIPTION(('Board2CAD B-Rep Analytical STEP AP214 Export'),'2;1');`,
      `FILE_NAME('${outFileName}','${timestamp}',('Board2CAD'),('Board2CAD Parametric Studio'),'Board2CAD StepBrepExporter v1.7','Board2CAD','');`,
      `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));`,
      'ENDSEC;',
      'DATA;',
      ...lines,
      'ENDSEC;',
      'END-ISO-10303-21;'
    ].join('\n');

    return {
      stepText,
      fileName: outFileName,
      stats
    };
  }
}

export const stepBrepExporter = new StepBrepExporter();
