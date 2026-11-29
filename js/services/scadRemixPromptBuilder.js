/**
 * Board2CAD — OpenSCAD Parametric Remix Prompt Builder (js/services/scadRemixPromptBuilder.js)
 * Builds structured multimodal AI prompts from extracted mesh features, locked dimensions/holes,
 * user instructions, and 4 orthographic/isometric projection images.
 */

export class ScadRemixPromptBuilder {
  /**
   * Builds the system + user prompt for AI-driven Mesh-to-OpenSCAD parametric reconstruction
   */
  buildPrompt({
    features,
    lockedConstraints = [],
    userInstructions = '',
    projectionImages = []
  }) {
    const dims = features?.dimensions || { width: 50, depth: 50, height: 10 };
    const summary = features?.summary || {};
    const holes = features?.holes || [];

    const compactFeaturesJson = {
      fileName: features?.fileName || 'mesh.stl',
      format: features?.format || 'stl',
      dimensionsMm: {
        width_X: dims.width,
        depth_Y: dims.depth,
        height_Z: dims.height
      },
      summary: {
        bodyCount: summary.bodyCount || 1,
        isManifold: Boolean(summary.isManifold),
        planarFaces: summary.planarFaceCount || 0,
        holeCount: holes.length,
        estimatedCornerRadiusMm: summary.estimatedCornerRadiusMm || 0,
        volumeMm3: summary.volumeMm3 || 0
      },
      bodies: (features?.bodies || []).map((b) => ({
        name: b.name,
        colorHex: b.colorHex,
        width_X: Number((b.bounds?.width || 0).toFixed(1)),
        depth_Y: Number((b.bounds?.depth || 0).toFixed(1)),
        height_Z: Number((b.bounds?.height || 0).toFixed(1)),
        planarFaceCount: b.planarFaces?.length || 0,
        holeCount: b.holes?.length || 0
      })),
      detectedHoles: holes.map((h) => ({
        id: h.id,
        label: h.label,
        axis: h.axis,
        centerMm: [Number(h.cx.toFixed(1)), Number(h.cy.toFixed(1)), Number(h.cz.toFixed(1))],
        diameterMm: Number(h.diameter.toFixed(1)),
        depthMm: Number(h.depth.toFixed(1)),
        through: Boolean(h.through)
      }))
    };

    const lockedText =
      lockedConstraints.length > 0
        ? lockedConstraints
            .map((c) => `- [BLOCCATO - NON MODIFICARE] ${c.label}: ${c.valueText}`)
            .join('\n')
        : '- Nessuna quota bloccata esplicitamente (mantieni comunque fedeltà alle quote rilevate dove non richiesto altrimenti).';

    const cleanInstructions =
      (userInstructions || '').trim() ||
      'Ricostruisci il modello in OpenSCAD parametrico pulito mantenendo le quote rilevate e aggiungendo parametri Customizer per spessori, raccordi e tolleranza fori.';

    return `Sei un Senior CAD Automation Engineer esperto in Reverse Engineering Mesh-to-CAD e OpenSCAD / MakerWorld Customizer.

OBIETTIVO:
Analizza il JSON delle feature geometriche estratte dalla mesh originale e le ${projectionImages.length} viste ortografiche/isometriche allegate (Top, Front, Right, Iso), applica le modifiche richieste dall'utente e genera uno script OpenSCAD (.scad) PULITO, PARAMETRICO e 100% MANIFOLD.

REGOLE FERREE E INDEROGABILI:
1. DIVIETO ASSOLUTO DI polyhedron():
   - È SEVERAMENTE VIETATO usare \`polyhedron()\` con liste di triangoli/vertici grezzi!
   - Devi ricostruire la geometria usando SOLO primitive CAD pulite e booleane: \`cube()\`, \`cylinder()\`, \`linear_extrude()\`, \`hull()\`, \`offset()\`, \`difference()\`, \`union()\`, \`translate()\`, \`rotate()\`, \`color("#RRGGBB")\`.
2. VARIABILI IN TESTA COMPATIBILI CON OPENSCAD / MAKERWORLD CUSTOMIZER:
   - Tutte le variabili modificabili devono stare all'inizio dello script, raggruppate ESATTAMENTE in queste tab:
     /* [Dimensioni Principali] */
     // es. part_length = ${dims.width}; // [10:0.5:300]
     /* [Rinforzi e Tolleranze] */
     // es. wall_thickness = 2.5; // [1.2:0.1:6.0]
     // es. fillet_radius = ${summary.estimatedCornerRadiusMm || 1.5}; // [0:0.5:8]
     // es. hole_clearance = 0.2; // [0:0.05:0.8]
     /* [Quote Bloccate] */
     // Inserisci qui eventuali quote bloccate dall'utente (senza slider o con commento [LOCKED])
3. GEOMETRIA 100% MANIFOLD (WATERTIGHT):
   - Definisci \`eps = 0.05;\` e \`$fn = 36;\`.
   - Tutti i tagli \`difference()\` per i fori passanti devono estendersi di \`-0.1\` sotto e \`+0.2\` sopra per evitare facce coplanari.
   - Le unioni devono compenetrarsi di \`eps = 0.05\` mm.
4. RISPETTO ASSOLUTO DELLE QUOTE BLOCCATE:
${lockedText}

=== FEATURE GEOMETRICHE ESTRATTE DALLA MESH (PRECISIONE 0.1 MM) ===
${JSON.stringify(compactFeaturesJson, null, 2)}

=== ISTRUZIONI DI REMIX DELL'UTENTE ===
${cleanInstructions}

OUTPUT RICHIESTO:
Restituisci ESCLUSIVAMENTE il codice OpenSCAD (.scad) completo, valido e pronto alla compilazione, senza spiegazioni fuori dal codice.`;
  }

  /**
   * Validates that the generated .scad obeys Remix rules (no raw polyhedron, has Customizer tabs)
   */
  validateGeneratedScad(scadCode = '') {
    const code = String(scadCode || '').trim();
    const warnings = [];
    const hasPolyhedron = /\bpolyhedron\s*\(/i.test(code);
    if (hasPolyhedron) {
      warnings.push('Lo script contiene `polyhedron()`: è consigliato rigenerare usando solo primitive CAD pulite.');
    }
    const hasCustomizerTabs = /\/\*\s*\[[^\]]+\]\s*\*\//.test(code);
    if (!hasCustomizerTabs) {
      warnings.push('Mancano le tab Customizer (`/* [Dimensioni Principali] */`).');
    }
    return {
      ok: !hasPolyhedron && code.length > 40,
      hasPolyhedron,
      hasCustomizerTabs,
      warnings
    };
  }
}

export const scadRemixPromptBuilder = new ScadRemixPromptBuilder();
