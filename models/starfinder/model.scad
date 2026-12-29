eps = 0.05;
// =========================================================
// STARFINDER - GUSCIO RASPBERRY PI 2B+ CON TORRETTA CAM
// Codice parametrico OpenSCAD
// =========================================================

/* [Cosa visualizzare] */
mostra_base = true;
mostra_coperchio = true;
mostra_torretta = true;
mostra_obiettivo = true; // Solo anteprima visiva

/* [Dimensioni Principali Scatola (mm)] */
// Misure standard Raspberry Pi 2 B+: 85 x 56 mm + gioco interno
lungh_ext = 91.0;        // Asse X (lato lungo)
largh_ext = 62.0;        // Asse Y (lato corto)
alt_base  = 24.0;        // Altezza corpo base
raggio_angoli = 5.0;     // Arrotondamento spigoli esterni
spessore_parete = 2.0;   // Spessore pareti
spessore_coperchio = 2.0;

/* [Tolleranze Incastro (Lip & Groove)] */
tolleranza = 0.25;       // Gioco per stampa 3D
alt_labbro = 1.5;        // Altezza bordino d'incastro

/* [Dimensioni Torretta Fotocamera (mm)] */
cam_x_pos = -10.0;       // Posizione lungo asse X rispetto al centro
cam_y_pos = 4.0;         // Posizione lungo asse Y rispetto al centro
cam_larg  = 29.0;        // Larghezza esterna torretta
cam_prof  = 24.0;        // Profondità base torretta
cam_alt   = 29.0;        // Altezza massima torretta
cam_front_alt = 28.0;    // Altezza piastrina frontale lente
cam_piastra_sp = 3.0;    // Spessore piastrina frontale

/* [Obiettivo 3.6mm IR] */
diam_foro_lente = 14.5;  // Foro filettatura M12/supporto lente
diam_lente_ext  = 16.0;  // Diametro ghiera esterna
lungh_lente     = 14.0;  // Sporgenza lente

$fn = 64;

// =========================================================
// MODULO DI UTILITÀ: PARALLELEPIPEDO ARROTONDATO
// =========================================================
module box_arrotondato(x, y, z, r) {
    hull() {
        for (px = [-x/2 + r, x/2 - r])
            for (py = [-y/2 + r, y/2 - r])
                translate([px, py, 0])
                    cylinder(h = z, r = r);
    }
}

// =========================================================
// 1. BASE DEL GUSCIO (con fori porte Ethernet/USB e MicroUSB)
// =========================================================
module base_guscio() {
    difference() {
        // Corpo esterno pieno
        box_arrotondato(lungh_ext, largh_ext, alt_base, raggio_angoli);

        // Svuotamento interno
        translate([0, 0, spessore_parete])
            box_arrotondato(
                lungh_ext - spessore_parete * 2,
                largh_ext - spessore_parete * 2,
                alt_base,
                max(1, raggio_angoli - spessore_parete)
            );

        // Apertura frontale per Ethernet + 2 porte USB (lato X+)
        // Porta Ethernet
        translate([lungh_ext/2 - spessore_parete - 1, -19.5, 4.0])
            cube([spessore_parete + 2, 16.5, 14.5]);
        // Coppia USB 1
        translate([lungh_ext/2 - spessore_parete - 1, 0.0, 4.0])
            cube([spessore_parete + 2, 15.0, 16.5]);
        // Coppia USB 2 (dove nelle foto spunta il dongle nero)
        translate([lungh_ext/2 - spessore_parete - 1, 17.5, 4.0])
            cube([spessore_parete + 2, 15.0, 16.5]);

        // Apertura laterale per alimentazione Micro-USB (lato Y-)
        translate([-25.0, -largh_ext/2 - 1, 4.0])
            cube([11.0, spessore_parete + 2, 7.0]);
    }
}

// =========================================================
// 2. COPERCHIO SUPERIORE (con labbro d'incastro e feritoia)
// =========================================================
module coperchio_guscio() {
    // Piastra superiore piatta
    box_arrotondato(lungh_ext, largh_ext, spessore_coperchio, raggio_angoli);

    // Labbro inferiore per incastrarsi nella base
    difference() {
        translate([0, 0, -alt_labbro])
            box_arrotondato(
                lungh_ext - spessore_parete * 2 - tolleranza * 2,
                largh_ext - spessore_parete * 2 - tolleranza * 2,
                alt_labbro,
                max(1, raggio_angoli - spessore_parete - tolleranza)
            );
        translate([0, 0, -alt_labbro - 0.5])
            box_arrotondato(
                lungh_ext - spessore_parete * 4 - tolleranza * 2,
                largh_ext - spessore_parete * 4 - tolleranza * 2,
                alt_labbro + 1,
                max(1, raggio_angoli - spessore_parete * 2)
            );
    }
}

// =========================================================
// 3. TORRETTA FOTOCAMERA (con profilo posteriore inclinato)
// =========================================================
module torretta_camera() {
    // Corpo principale con smusso/inclinazione posteriore
    difference() {
        translate([-cam_prof/2, -cam_larg/2, 0])
            hull() {
                // Base rettangolare
                cube([cam_prof, cam_larg, 0.1]);
                // Parete frontale alta (lato verso X+)
                translate([cam_prof - 12, 0, cam_alt - 0.1])
                    cube([12, cam_larg, 0.1]);
                // Spigolo posteriore basso (crea lo scivolo inclinato)
                translate([0, 0, cam_alt * 0.48])
                    cube([2, cam_larg, 0.1]);
            }

        // Svuotamento interno per il modulo camera e il cavo flat
        translate([-cam_prof/2 + 2.0, -cam_larg/2 + 2.0, -1])
            cube([cam_prof - 4.0, cam_larg - 4.0, cam_alt - 2.0]);
    }

    // Piastrina frontale porta-lente
    difference() {
        translate([cam_prof/2, -cam_larg/2, 0])
            cube([cam_piastra_sp, cam_larg, cam_front_alt]);
        
        // Foro centrale per l'obiettivo
        translate([cam_prof/2 - 1, 0, cam_front_alt * 0.56])
            rotate([0, 90, 0])
            cylinder(h = cam_piastra_sp + 2, d = diam_foro_lente);
    }
}

// =========================================================
// 4. MODELLO VISIVO OBIETTIVO 3.6mm IR (Non da stampare)
// =========================================================
module obiettivo_anteprima() {
    color("#1e1e1e")
    translate([cam_prof/2 + cam_piastra_sp, 0, cam_front_alt * 0.56])
        rotate([0, 90, 0]) {
            cylinder(h = lungh_lente * 0.5, d = diam_lente_ext - 1.5);
            translate([0, 0, lungh_lente * 0.5])
                cylinder(h = lungh_lente * 0.5, d = diam_lente_ext);
            // Anello lente in vetro
            color("#2d4a6a")
                translate([0, 0, lungh_lente - 0.5])
                cylinder(h = 1.0, d = diam_lente_ext * 0.55);
        }
}

// =========================================================
// ASSEMBLAGGIO FINALE
// =========================================================
if (mostra_base) {
    color("#f0f0f0") base_guscio();
}

if (mostra_coperchio) {
    difference() {
        color("#f5f5f5")
        translate([0, 0, alt_base])
            coperchio_guscio();
        
        // Feritoia passante sul coperchio per far salire il cavo flat della camera
        translate([cam_x_pos - 6, cam_y_pos - 10, alt_base - alt_labbro - 1])
            cube([12, 20, spessore_coperchio + alt_labbro + 2]);
    }
}

if (mostra_torretta) {
    color("#f2f2f2")
    translate([cam_x_pos, cam_y_pos, alt_base + spessore_coperchio])
        torretta_camera();
}

if (mostra_obiettivo) {
    translate([cam_x_pos, cam_y_pos, alt_base + spessore_coperchio])
        obiettivo_anteprima();
}