eps = 0.05;
// ATTREZZO CAPELLI "TOPSY" PICCOLO - 144 mm (Sezione arrotondata WASM)
$fn = 20;

L_tot     = 144.0; // Lunghezza totale esatta
spessore  = 2.8;   // Spessore Z totale
r_bordo   = 0.85;  // Raggio di arrotondamento superiore/inferiore
r_anello  = 1.30;  // Semi-larghezza anello superiore (~2.6 mm)
r_asola   = 1.10;  // Semi-larghezza asola inferiore (~2.2 mm)
r_punta   = 0.95;  // Raggio punta inferiore

estrudi_arrotondato(spessore, r_bordo, passi = 4) {
    y_top   = L_tot - r_anello;
    y_collo = 94.0;
    y_as_su = 48.0;
    y_as_gi = 12.0;

    // 1. Anello superiore
    for (s = [-1, 1]) {
        curva_bezier_2d(
            [0, y_collo], [s * 15.0, 112.0], [s * 18.0, y_top], [0, y_top],
            r_anello, passi = 16
        );
    }

    // 2. Stelo centrale
    segmento_2d([0, y_collo], [0, y_as_su], 1.70, 1.60);

    // 3. Asola inferiore
    for (s = [-1, 1]) {
        curva_bezier_2d(
            [0, y_as_su], [s * 6.2, 36.0], [s * 6.2, 22.0], [0, y_as_gi],
            r_asola, passi = 12
        );
    }

    // 4. Punta inferiore (termina a Y = 0)
    segmento_2d([0, y_as_gi], [0, r_punta], 1.50, r_punta);
}

// --- MODULO DI ESTRUSIONE ARROTONDATA (VELOCE IN 2D) ---
module estrudi_arrotondato(h, r, passi = 4) {
    h_centro = h - 2 * r;
    if (h_centro > 0) {
        translate([0, 0, r])
            linear_extrude(height = h_centro + 0.02)
                children();
    }
    for (i = [0 : passi - 1]) {
        a1 = (i / passi) * 90;
        a2 = ((i + 1) / passi) * 90;
        z1 = r * sin(a1);
        z2 = r * sin(a2);
        r_off = r * (1 - cos((a1 + a2) / 2));

        // Bombatura superiore
        translate([0, 0, h - r + z1])
            linear_extrude(height = (z2 - z1) + 0.02)
                offset(r = -r_off)
                    children();

        // Bombatura inferiore (leggermente meno rientrata per adesione al piatto)
        translate([0, 0, r - z2])
            linear_extrude(height = (z2 - z1) + 0.02)
                offset(r = -r_off * 0.70)
                    children();
    }
}

function bezier(t, p0, p1, p2, p3) =
    pow(1 - t, 3) * p0 + 3 * pow(1 - t, 2) * t * p1 +
    3 * (1 - t) * pow(t, 2) * p2 + pow(t, 3) * p3;

module segmento_2d(p1, p2, r1, r2) {
    hull() {
        translate(p1) circle(r = r1);
        translate(p2) circle(r = r2);
    }
}

module curva_bezier_2d(p0, p1, p2, p3, r, passi = 16) {
    for (i = [0 : passi - 1]) {
        segmento_2d(
            bezier(i / passi, p0, p1, p2, p3),
            bezier((i + 1) / passi, p0, p1, p2, p3),
            r, r
        );
    }
}