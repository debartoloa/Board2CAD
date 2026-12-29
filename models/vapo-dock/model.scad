eps = 0.05;
// ============================================================================
// ORGANIZER DA SCRIVANIA "VAPE DOCK" - VERSIONE VELOCE (LIGHTWEIGHT)
// Torretta ribassata + camere interne cave dal basso (Zero supporti)
// Unità: millimetri (mm)
// ============================================================================

$fn = 48;

// --- DIMENSIONI GENERALI ---
larg_tot   = 152.0;  // Larghezza totale organizer
spess_par  = 3.0;    // Spessore uniforme pareti esterne (leggero ma solido)
r_angoli   = 5.0;    // Raggio arrotondamento spigoli esterni

// --- FILA POSTERIORE (SIGARETTE ELETTRONICHE) ---
h_retro    = 52.0;   // Altezza ottimizzata (era 68 mm - taglia ~25% del tempo)
prof_retro = 36.0;   // Leggermente più compatto (era 38 mm)
d_snello   = 21.0;   // 3 fori per modelli snelli (< 20 mm)
d_largo    = 26.0;   // 2 fori per modelli larghi (20–24 mm)
prof_fori  = 46.0;   // Profondità alloggiamenti (fondo pieno 6 mm)

// --- FILA CENTRALE (CARTUCCE CILINDRICHE) ---
h_centro   = 26.0;   // Altezza ottimizzata (era 30 mm)
prof_cent  = 27.0;   // Profondità gradino centrale
d_cartucc  = 19.0;   // 6 fori per cartucce trasparenti
prof_cart  = 20.0;   // Profondità incavi cartucce

// --- FILA ANTERIORE (VASCHETTA APERTA) ---
h_front    = 18.0;   // Altezza bordo anteriore
prof_front = 30.0;   // Profondità vaschetta anteriore
r_vasca    = 3.0;    // Raggio angoli interni vaschetta

// --- INCISIONE FRONTALE ---
testo_front   = "VAPE DOCK";
prof_inciso   = 1.0;   // Profondità incasso (lascia 2.0 mm di parete piena dietro)
dim_testo     = 8.5;   // Altezza lettere

// --- CALCOLI POSIZIONI Y ---
y_front  = 0;
y_centro = prof_front;
y_retro  = prof_front + prof_cent;

// ============================================================================
// ASSEMBLAGGIO PRINCIPALE
// ============================================================================
difference() {
    // 1. Corpo a 3 gradoni (con leggera sovrapposizione per unione solida)
    union() {
        blocco_gradino(larg_tot, prof_retro, h_retro,  y_retro);
        blocco_gradino(larg_tot, prof_cent + 4, h_centro, y_centro);
        blocco_gradino(larg_tot, prof_front + 4, h_front, y_front);
    }

    // 2. Fori posteriori: 3 snelli (sinistra) + 2 larghi (destra)
    pos_x_snelli = [20, 46, 72];
    for (x = pos_x_snelli) {
        translate([x, y_retro + prof_retro/2, h_retro - prof_fori]) {
            cylinder(d = d_snello, h = prof_fori + 2);
            // Foro di pulizia/aria sul fondo
            translate([0, 0, -10])
                cylinder(d = 6.0, h = 12);
        }
    }

    pos_x_larghi = [102, 132];
    for (x = pos_x_larghi) {
        translate([x, y_retro + prof_retro/2, h_retro - prof_fori]) {
            cylinder(d = d_largo, h = prof_fori + 2);
            // Foro di pulizia/aria sul fondo
            translate([0, 0, -10])
                cylinder(d = 6.0, h = 12);
        }
    }

    // 3. Fori centrali per 6 cartucce cilindriche
    for (i = [0 : 5]) {
        x = 16 + i * 24;
        translate([x, y_centro + prof_cent/2, h_centro - prof_cart]) {
            cylinder(d = d_cartucc, h = prof_cart + 2);
        }
    }

    // 4. Vaschetta anteriore svuota-tasche (centrata con pareti uniformi)
    translate([spess_par, spess_par, spess_par]) {
        linear_extrude(height = h_front)
            translate([r_vasca, r_vasca])
                offset(r = r_vasca)
                    square([
                        larg_tot - 2*spess_par - 2*r_vasca,
                        prof_front - 2*spess_par - 2*r_vasca
                    ]);
    }

    // 5. SVUOTAMENTO SOTTO IL GRADINO CENTRALE (elimina infill inutile!)
    // Scava la pancia dal basso lasciando intatti i bordi e i fondi dei fori
    translate([spess_par + 3, y_centro + spess_par, -1]) {
        linear_extrude(height = (h_centro - prof_cart) - 1.5)
            square([larg_tot - 2*spess_par - 6, prof_cent - 2*spess_par]);
    }

    // 6. Incisione frontale incassata: Nuvoletta + "VAPE DOCK"
    translate([larg_tot/2, prof_inciso, h_front/2])
        rotate([90, 0, 0])
            linear_extrude(height = prof_inciso + 0.5) {
                translate([-36, 0])
                    nuvola_2d();
                translate([8, 0])
                    text(
                        testo_front,
                        size = dim_testo,
                        font = "Liberation Sans:style=Bold",
                        halign = "center",
                        valign = "center",
                        spacing = 1.05
                    );
            }
}

// ============================================================================
// MODULI DI SUPPORTO
// ============================================================================
module blocco_gradino(w, p, h, y_pos) {
    translate([0, y_pos, 0])
        linear_extrude(height = h)
            translate([r_angoli, r_angoli])
                offset(r = r_angoli)
                    square([w - 2*r_angoli, p - 2*r_angoli]);
}

module nuvola_2d() {
    union() {
        translate([-5.5, -3.2])
            square([11.0, 4.0]);
        translate([-5.5, -1.0]) circle(r = 2.2);
        translate([ 5.5, -1.0]) circle(r = 2.2);
        translate([-2.5,  1.2]) circle(r = 3.0);
        translate([ 2.2,  1.6]) circle(r = 3.4);
    }
}