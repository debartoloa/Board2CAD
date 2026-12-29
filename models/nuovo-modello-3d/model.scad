eps = 0.05;
// ATTREZZO CAPELLI "TOPSY" GRANDE - 195 mm (Sezione arrotondata WASM)
$fn = 20;

L_tot     = 195.0; // Lunghezza totale esatta
spessore  = 3.4;   // Spessore Z totale
r_bordo   = 1.00;  // Raggio di arrotondamento superiore/inferiore
r_anello  = 1.55;  // Semi-larghezza anello superiore (~3.1 mm)
r_punta   = 1.25;  // Raggio punta inferiore

estrudi_arrotondato(spessore, r_bordo, passi = 4) {
    y_top   = L_tot - r_anello;
    y_collo = 113.0;

    // 1. Anello superiore ampio
    for (s = [-1, 1]) {
        curva_bezier_2d(
            [s * 1.6, y_collo], [s * 26.0, 138.0], [s * 30.0, y_top], [0, y_top],
            r_anello, passi = 18
        );
    }

    // 2. Manico rastremato [Y, semi-larghezza_X]
    profilo_manico = [
        [y_collo, 3.4],
        [103.0,   4.8],
        [93.0,    5.4],
        [75.0,    4.4],
        [45.0,    2.9],
        [18.0,    1.9],
        [r_punta, r_punta]
    ];

    for (i = [0 : len(profilo_manico) - 2]) {
        a = profilo_manico[i];
        b = profilo_manico[i + 1];
        segmento_2d([0, a[0]], [0, b[0]], a[1], b[1]);
    }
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

module curva_bezier_2d(p0, p1, p2, p3, r, passi = 18) {
    for (i = [0 : passi - 1]) {
        segmento_2d(
            bezier(i / passi, p0, p1, p2, p3),
            bezier((i + 1) / passi, p0, p1, p2, p3),
            r, r
        );
    }
}