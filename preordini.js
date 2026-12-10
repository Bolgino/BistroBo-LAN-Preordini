// ====================== CONFIGURAZIONE FIREBASE ======================
const preordiniRef = db.ref("preordini");
window.isLoggedInCassa = false;
window.isLoggedInAdmin = false;
window.settings = window.settings || {};
window.notificatiCassa = new Set(JSON.parse(localStorage.getItem("notificatiCassa") || "[]"));
window.notificatiAdmin = new Set(JSON.parse(localStorage.getItem("notificatiAdmin") || "[]"));
window.comandeNotificate = new Set(JSON.parse(localStorage.getItem("comandeNotificate") || "[]"));
let carrelloCliente = []; // Qui salveremo i piatti configurati dal cliente

// BUG-63: il testo scritto dal cliente (nome, telefono, indirizzo, note…) va mostrato come testo, mai come HTML
function escapeHtml(testo) {
    return String(testo ?? "").replace(/[&<>"'`]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[ch]));
}
// BUG-61 (IMP-15): con "Telefono obbligatorio nei preordini" acceso il campo telefono compare anche in Fila e al Tavolo
// (Deliveroo ed Evento lo mostrano e lo chiedono già)
function telefonoRichiestoDallaModalita() { return window.currentPreorderMode === "deliveroo" || window.currentPreorderMode === "sanmatteo"; }
function aggiornaCampoTelefonoRichiesto() {
    const telWrap = document.getElementById("telefonoWrapper");
    if (!telWrap || telefonoRichiestoDallaModalita()) return;
    telWrap.style.display = (window.settings && window.settings.preordiniRichiediInfo === true) ? "block" : "none";
}
let ingredientiGlobali = {}; // Per avere gli ingredienti sempre a disposizione

// ================================================================
// 🔹 1️⃣ GESTIONE TEMA GLOBALE (Manuale, Stagionale, Notte)
// ================================================================
let temaManualeDB = "default";
let temiStagionaliDB = false;
let modalitaNotteDB = false;

function getStagioneCorrente() {
    const oggi = new Date();
    const mese = oggi.getMonth() + 1; // 1-12
    const giorno = oggi.getDate();

    if ((mese === 3 && giorno >= 21) || mese === 4 || mese === 5 || (mese === 6 && giorno <= 20)) return "primavera";
    if ((mese === 6 && giorno >= 21) || mese === 7 || mese === 8 || (mese === 9 && giorno <= 22)) return "estate";
    if ((mese === 9 && giorno >= 23) || mese === 10 || mese === 11 || (mese === 12 && giorno <= 20)) return "autunno";
    return "inverno";
}

function valutaEApplicaTemaFinale() {
    let temaFinale = temaManualeDB;
    if (temiStagionaliDB) temaFinale = getStagioneCorrente();
    if (modalitaNotteDB) {
        const ora = new Date().getHours();
        if (ora >= 21 || ora < 5) temaFinale = "notte";
    }

    document.body.className = document.body.className.replace(/\btema-\S+/g, '');
    document.body.classList.add("tema-" + temaFinale);
    document.body.classList.add("tema-caricato");
    
    const bg = document.getElementById("themeBackground");
    if (bg) bg.style.display = "block";

    localStorage.setItem("temaSelezionato", temaFinale);
    if (typeof aggiornaTitoloPreordini === "function") aggiornaTitoloPreordini(temaFinale);
}

// Chiamata di fallback per vecchi riferimenti nel codice
async function applicaTemaDaDatabase() { valutaEApplicaTemaFinale(); }

function listenTemaRealtime() {
    db.ref("impostazioni/tema").on("value", snap => { temaManualeDB = snap.val() || "default"; valutaEApplicaTemaFinale(); });
    db.ref("impostazioni/temiStagionaliAttivi").on("value", snap => { temiStagionaliDB = snap.val() === true; valutaEApplicaTemaFinale(); });
    db.ref("impostazioni/modalitaNotte").on("value", snap => { modalitaNotteDB = snap.val() === true; valutaEApplicaTemaFinale(); });
    setInterval(valutaEApplicaTemaFinale, 60000);
}
// Ascolta le chiusure globali anche dal file dei preordini
db.ref("impostazioni/chiusuraServizio").on("value", snap => {
    const datiChiusura = snap.val() || {};
    window.repartiChiusi = datiChiusura.abilitato === true ? (datiChiusura.chiusi || {}) : {}; // BUG-98
    // Richiama istantaneamente la funzione di blocco senza dover riscaricare il menù
    if (typeof window.aggiornaDisponibilitaPiatti === "function") {
        window.aggiornaDisponibilitaPiatti();
    }
});
function aggiornaTitoloPreordini(tema) {
    const titolo = document.querySelector(".preordine-title");
    if (!titolo) return;
}
function generaBadgeDiete(piatto) {
    if (!piatto.tags) return "";
    let badges = "";
    if (piatto.tags.sg) badges += `<span class="badge-diet badge-sg" title="Senza Glutine">SG</span>`;
    if (piatto.tags.sl) badges += `<span class="badge-diet badge-sl" title="Senza Lattosio">SL</span>`;
    if (piatto.tags.v)  badges += `<span class="badge-diet badge-v" title="Vegetariano">V</span>`;
    if (piatto.tags.vg) badges += `<span class="badge-diet badge-vg" title="Vegano">VG</span>`;
    return badges;
}
// ================================================================
// ========== 2️⃣ PARTE INTERNA (CASSA + ADMIN) ====================
// ================================================================

// 🔹 Aggiornamento realtime preordiniAbilitati
// BUG-115: stato del bottone del cliente deciso in un solo punto (preordini accesi + modalità del link accesa)
function aggiornaBottoneInvioCliente() {
    const inviaBtn = document.getElementById("inviaPreordineBtn");
    if (!inviaBtn) return;
    const globali = !!(window.settings && window.settings.preordiniAbilitati === true);
    const modo = window.__modoPreordineAttivo !== false; // finché la modalità non è stata letta non blocca
    inviaBtn.disabled = !globali || !modo;
    inviaBtn.innerText = !globali ? "⚠ Preordini disabilitati" : (modo ? "📩 Invia Preordine" : "⚠ Questa modalità è disabilitata");
    inviaBtn.style.background = (globali && modo) ? "linear-gradient(135deg, #4caf50, #2e7d32)" : "#999";
}
db.ref("impostazioni/preordiniAbilitati").on("value", snap => {
    const val = snap.val() ?? false;
    window.settings.preordiniAbilitati = val;

    // 🔹 Clienti
    const inviaBtn = document.getElementById("inviaPreordineBtn");
    const menuDiv = document.getElementById("menuClienti");
    if (menuDiv) menuDiv.style.visibility = "hidden";

    if (inviaBtn) aggiornaBottoneInvioCliente(); // BUG-115
    if (menuDiv) {
        // Mostra sempre il div
        menuDiv.style.visibility = "visible";

        if (!val) {
            menuDiv.innerHTML = "<p>I preordini sono disabilitati.</p>";
        } else {
            menuDiv.innerHTML = "";
        }
    }

    // Inizializza sempre la UI
    initPreordiniClienti();


    // 🔹 Cassa
    const tabBtnCassa = document.getElementById("preordiniTabBtn");
    if (tabBtnCassa) tabBtnCassa.style.display = val ? "inline-block" : "none";

    // 🔹 Admin: disabilita/abilita tutti i bottoni Aggiungi già renderizzati
    document.querySelectorAll(".order.admin-preordine .aggiungi").forEach(btn => {
        btn.disabled = !val;
    });
});
/*
document.getElementById("passaACassaBtn")?.addEventListener("click", async () => {
    // Sto simulando la cassa → l’admin NON deve essere considerato admin ora
    isLoggedInCassa = true;
    isLoggedInAdmin = false;
    preordiniRef.off();
    initPreordiniInterni();



    // Prendi i preordini correnti dal DB
    const snap = await preordiniRef.once("value");
    const data = snap.val() || {};

    // Mostra la tab con tutti i preordini
    renderPreordiniCassa(data);
});
document.getElementById("passaAAdminBtn")?.addEventListener("click", async () => {
    // Sto simulando il ritorno a Admin → non sono più in modalità Cassa
    isLoggedInAdmin = true;
    isLoggedInCassa = false;

    try {
        db.ref("ingredienti").off();
        db.ref("comande").off();
        db.ref("menu").off();
        db.ref("utenti").off();
    } catch(e) {}

    // Prima reset
    preordiniRef.off();

    // 🔥 PRIMA ATTACCO LISTENER
    initPreordiniInterni();

    // 🔥 SOLO DOPO prendo lo stato attuale (sincronizzo subito la UI)
    const snap = await preordiniRef.once("value");
    const data = snap.val() || {};
    renderPreordiniAdmin(data);

});
*/
function initPreordiniInterni() {
    if (typeof checkOnline === "function" && !checkOnline(true)) return;

    // NON determinare automaticamente isLoggedInCassa qui
    // Lo setti al login e/o clic sul pulsante "Passa a Cassa"

    preordiniRef.on("value", snap => {
        const data = snap.val() || {};

        // 🔥 render sempre aggiornati
        if (isLoggedInAdmin) {
            renderPreordiniAdmin(data);
        }

        if (isLoggedInCassa && !isLoggedInAdmin) {
            renderPreordiniCassa(data);
        }
    });


}
function formattaPrezzoSingolo(pi) {
    if (typeof calcolaPrezzoConSconto === "function") {
        return (calcolaPrezzoConSconto(pi) / (pi.quantita || 1)).toFixed(2);
    }
    return (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)).toFixed(2);
}

function generaHtmlVariantiPreordine(pi) {
    let html = "";
    // Varianti del piatto principale
    if (pi.varianti && pi.varianti.length > 0) {
        let conteggio = {};
        pi.varianti.forEach(v => {
            let key = v.tipo + "_" + v.nome;
            if (!conteggio[key]) conteggio[key] = { tipo: v.tipo, nome: v.nome, count: 0 };
            conteggio[key].count++;
        });
        const varTxt = Object.values(conteggio).map(v => {
            let qTxt = v.count > 1 ? `${v.count}x ` : "";
            return v.tipo === "aggiunta" ? `<span style="color:green; font-weight:bold;">+ ${qTxt}${escapeHtml(v.nome)}</span>` : `<span style="color:red; font-weight:bold;">- Senza ${escapeHtml(v.nome)}</span>`;
        }).join(", ");
        html += `<div style="font-size:0.8em; color:#333; margin-top:2px;">${varTxt}</div>`;
    }
    // Contorni e relative varianti
    if (pi.contorniScelti && pi.contorniScelti.length > 0) {
        const cTxt = pi.contorniScelti.map(c => {
            let cVarTxt = "";
            if (c.varianti && c.varianti.length > 0) {
                let conteggioC = {};
                c.varianti.forEach(v => {
                    let key = v.tipo + "_" + v.nome;
                    if (!conteggioC[key]) conteggioC[key] = { tipo: v.tipo, nome: v.nome, count: 0 };
                    conteggioC[key].count++;
                });
                cVarTxt = " <small style='color:#777;'>(" + Object.values(conteggioC).map(v => {
                    let qTxt = v.count > 1 ? `${v.count}x ` : "";
                    return v.tipo === "aggiunta" ? `<span style="color:green; font-weight:bold;">+${qTxt}${escapeHtml(v.nome)}</span>` : `<span style="color:red; font-weight:bold;">-${escapeHtml(v.nome)}</span>`;
                }).join(", ") + ")</small>";
            }
            return `↳ ${escapeHtml(c.nome)}${cVarTxt}`;
        }).join("<br>");
        html += `<div style="font-size:0.85em; color:#d9534f; font-weight:bold; margin-top:3px;">Contorni:<br>${cTxt}</div>`;
    }
    return html;
}
// === Render Preordini Admin ===
async function renderPreordiniAdmin(data) {
    const lista = document.getElementById("listaPreordiniAdmin");
    if (!lista) return;
    // salva sempre lo stato attuale
    ultimiPreordini = data;
    // BUG-120 (LAN-08): due aggiornamenti ravvicinati disegnavano insieme ("Nessun preordine" + le schede): vale solo l'ultimo
    const mioDisegno = window.__disegnoPreordiniAdmin = (window.__disegnoPreordiniAdmin || 0) + 1;

    // Leggi impostazione asporto dal DB
    const snapAsporto = await db.ref("impostazioni/asportoAbilitato").once("value");
    const asportoAbilitato = snapAsporto.exists() && snapAsporto.val() === true;
    if (mioDisegno !== window.__disegnoPreordiniAdmin) return; // nel frattempo è arrivato un aggiornamento più nuovo
    lista.innerHTML = "";
    
    let ids = Object.keys(data || {});
    if (window.settings.ordinaPreordini) {
        ids.sort((a, b) => data[b].timestamp - data[a].timestamp); // nuovi prima
    } else {
        ids.sort((a, b) => data[a].timestamp - data[b].timestamp); // nuovi ultimi
    }


    if (ids.length === 0) {
        lista.innerHTML = "<p class='nessun-ordine'>Nessun preordine. Qui vivono tutti alla giornata! 🔮🤷‍♂️</p>";
        return;
    }

    for (const id of ids) {
        let div = lista.querySelector(`[data-id-preordine="${id}"]`);
        if (!div) {
            div = document.createElement("div");
            div.className = "order admin-preordine";
            div.dataset.idPreordine = id;
            lista.appendChild(div);
        }

        const p = data[id];

        const { cibo, bere, snack, extra1, extra2, extra3 } = separaComanda(p.piatti || []);
        
        // Mettiamo tutto il cibo e gli extra insieme per la visualizzazione semplificata nel riquadro.
        // Al momento dell'aggiunta alla Cassa verranno in automatico smistati correttamente!
        const piattiCibo = [...cibo, ...extra1, ...extra2, ...extra3]; 
        const piattiBere = bere;
        let piattiSnack = snack;
        
        let totale = 0;
        const piattiTotAdmin = Array.isArray(p.piatti) ? p.piatti : Object.values(p.piatti || {});
        piattiTotAdmin.forEach(pi => {
            if (typeof calcolaPrezzoConSconto === "function") {
                totale += calcolaPrezzoConSconto(pi, piattiTotAdmin);
            } else {
                totale += (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)) * (pi.quantita || 1);
            }
        });
        totale = Number(totale.toFixed(2));
        
        div.innerHTML = `
        
            <div class="order-header" style="flex-direction: column;">
                <div style="display:flex; align-items:center;">
                    <b>${escapeHtml(p.nome)}</b>
                    ${p.modalita === 'fila' ? `<span style="background:#E91E63; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🚶 In Fila</span>` : ""}
                    ${p.modalita === 'deliveroo' ? `<span style="background:#2196F3; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🛵 Deliveroo</span>` : ""}
                    ${p.modalita === 'sanmatteo' ? `<span style="background:#FFC107; color:#333; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🎪 Evento</span>` : ""}
                    ${p.modalita === 'tavolo' ? `<span style="background:#4CAF50; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🍽️ Tavolo ${escapeHtml(p.tavoloPreimpostato)}</span>` : ""}
                </div>
                
                <div style="margin-top: 5px; font-weight: normal; font-size: 0.9em; color: #555;">
                    ${p.telefono ? `<div><b>Telefono:</b> ${escapeHtml(p.telefono)}</div>` : ""}
                    ${p.posizione ? `<div><b>Posizione/Indirizzo:</b> ${escapeHtml(p.posizione)}</div>` : ""}
                    ${p.orarioConsegna ? `<div><b>Orario consegna:</b> ${escapeHtml(p.orarioConsegna)}</div>` : ""}
                </div>
            </div>

            <div class="order-body">
                ${piattiCibo.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${escapeHtml(pi.nome)}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiBere.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${escapeHtml(pi.nome)}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiSnack.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${escapeHtml(pi.nome)}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${p.note ? `
                <div style="margin-top:8px;"><i>Note: ${escapeHtml(p.note)}</i></div>
                ${window.settings.noteDestinazioniAbilitate ? `
                    <div style="margin-top:4px; font-size:0.85em;">
                        <b>Invia note a:</b>
                        ${["cucina", "bere", 
                            ...(window.settings.snackAbilitato ? ["snack"] : []),
                            ...(window.settings.extra1Abilitato ? ["extra1"] : []),
                            ...(window.settings.extra2Abilitato ? ["extra2"] : []),
                            ...(window.settings.extra3Abilitato ? ["extra3"] : [])
                        ].map(d => `
                            <label style="margin-right:10px;">
                                <input type="checkbox" class="note-destinazione" data-id="${id}" data-destinazione="${d}" ${p.noteDestinazioni?.includes(d) ? "checked" : ""}>
                                ${d.startsWith('extra') ? (window.nomiRepartiExtra?.[d] || d.charAt(0).toUpperCase() + d.slice(1)) : d.charAt(0).toUpperCase() + d.slice(1)}
                            </label>
                        `).join("")}
                    </div>
                ` : ""}
                ` : ""}
            </div>


            <div class="order-footer">
                <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
                    <span>
                        <b>Totale: €${totale.toFixed(2)}</b>
                        ${p.restoRichiesto && p.restoRichiesto > 0 ? `<span style="margin-left:8px;">(Resto: €${p.restoRichiesto})</span>` : ""}
                    </span>

                    <div style="display:flex; align-items:center; gap:10px;">
                       ${(p.modalita === "deliveroo" || p.modalita === "sanmatteo") ? `
                            <span style="color:#007b00; font-weight:bold; font-size:0.95em;">📦 Asporto (Auto)</span>
                        ` : (p.modalita === "fila" && window.settings.asportoAbilitato) ? `
                            <label>
                                <input type="checkbox" onchange="segnaAsporto('${id}', this.checked)" ${p.asporto ? 'checked' : ''}/> Asporto
                            </label>
                        ` : ""}
                        <label>
                            <select onchange="impostaMetodoPagamento('${id}', this.value)">
                                <option value="contanti" ${p.metodoPagamento === 'contanti' ? 'selected' : ''}>Contanti</option>
                                <option value="pos" ${p.metodoPagamento === 'pos' ? 'selected' : ''}>POS</option>
                                <option value="misto" ${p.metodoPagamento === 'misto' ? 'selected' : ''} style="display:none;">Misto / Separato</option>
                            </select>
                        </label>
                        <button onclick="apriPopupContiSeparatiPerPreordine('${id}')" style="background:#9C27B0; color:white; border:none; padding:6px 10px; border-radius:8px; font-weight:bold; cursor:pointer;">🧮 Dividi</button>
                        <button class="aggiungi" onclick="aggiungiPreordineAlleComande('${id}')">Aggiungi</button>
                        <button class="elimina" onclick="eliminaPreordine('${id}')">Elimina</button>

                    </div>
                </div>
            </div>
            <div>
                ${p.asporto ? `<div style="font-weight:bold; color:#007b00; margin-top:4px;">📦 Asporto</div>` : ""}

                <div style="font-size:0.8em; color:#777; margin-top:4px;">
                    🕒 Preordine arrivato alle ${p.orario || ''}
                </div>
            </div>
        `;
        const btnAggiungi = div.querySelector(".aggiungi");
        if (btnAggiungi) btnAggiungi.disabled = !window.settings.preordiniAbilitati;
        
    }
    const nuoviAdmin = ids.filter(id => !window.notificatiAdmin.has(id));


    if (isLoggedInAdmin && nuoviAdmin.length > 0) {
        // SOLO notifica, niente suono
        nuoviAdmin.forEach(id => {
            notifypreordini(`📩 Nuovo preordine: ${data[id].nome}`, "info", false);
            window.notificatiAdmin.add(id);

        });
        localStorage.setItem("notificatiAdmin", JSON.stringify([...window.notificatiAdmin]));
    }
}
// === Render Preordini Cassa ===
let ultimiPreordini = {};
function renderPreordiniCassa(data) {
    const lista = document.getElementById("listaPreordiniCassa");
    const tabBtn = document.getElementById("preordiniTabBtn");
    if (!lista || !tabBtn) return;
    lista.innerHTML = "";
    let ids = Object.keys(data || {});

    if (window.settings.ordinaPreordini) {
        ids.sort((a, b) => data[b].timestamp - data[a].timestamp); // nuovi prima
    } else {
        ids.sort((a, b) => data[a].timestamp - data[b].timestamp); // nuovi ultimi
    }

    // 🔹 Nascondi tab se preordini disabilitati
    if (!window.settings.preordiniAbilitati) {
        tabBtn.style.display = "none";
        lista.innerHTML = "<p>Il sistema dei preordini è disabilitato.</p>";
        return;
    }

    const entries = ids
        .map(id => [id, data[id]])
        .filter(([id, o]) => o.stato !== "aggiunto");

        if (entries.length === 0) {
        lista.innerHTML = "<p>Nessun preordine. Qui vivono tutti alla giornata! 🔮🤷‍♂️</p>";
        tabBtn.style.display = "none";
        ultimiPreordini = {};
        return;
    }
    // 🔹 Mostra tab sempre se ci sono preordini
    tabBtn.style.display = "inline-block";

    // 🔹 Notifica solo i preordini realmente nuovi
    const nuovi = entries.filter(([id]) => !window.notificatiCassa.has(id));


    if (isLoggedInCassa && !isLoggedInAdmin && nuovi.length > 0) {
        document.getElementById("preordiniTabBtn")?.classList.add("tab-lampeggia");
        if (window.settings?.suonoPreordini && window.settings?.suonoCassa && typeof playSound === "function") {
            playSound("nuovo_preordine");
        }



        // mostra notifiche singole
        nuovi.forEach(([id, p]) => {
            notifypreordini(`📩 Nuovo preordine: ${p.nome}`, "info", false);
            window.notificatiCassa.add(id);
        });

        // aggiorna localStorage
        localStorage.setItem("notificatiCassa", JSON.stringify([...window.notificatiCassa]));
    }
    // Aggiorna stato globale
    ultimiPreordini = Object.fromEntries(entries);

    entries.forEach(([id, p]) => {
        const { cibo, bere, snack, extra1, extra2, extra3 } = separaComanda(p.piatti || []);
        
        // Mettiamo tutto il cibo e gli extra insieme per la visualizzazione semplificata nel riquadro.
        // Al momento dell'aggiunta alla Cassa verranno in automatico smistati correttamente!
        const piattiCibo = [...cibo, ...extra1, ...extra2, ...extra3]; 
        const piattiBere = bere;
        let piattiSnack = snack;

        let totale = 0;
        // BUG-44: prima era prezzo × quantità (senza aggiunte, contorni e sconti)
        const piattiTot = Array.isArray(p.piatti) ? p.piatti : Object.values(p.piatti || {});
        piattiTot.forEach(pi => totale += (typeof calcolaPrezzoConSconto === "function")
            ? calcolaPrezzoConSconto(pi, piattiTot)
            : (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)) * (pi.quantita || 1));
        totale = Number(totale.toFixed(2));

        const div = document.createElement("div");
        div.className = "order cassa-preordine";

        div.innerHTML = `
           <div class="order-header" style="flex-direction: column;">
                <div style="display:flex; align-items:center;">
                    <b>${escapeHtml(p.nome)}</b>
                    ${p.modalita === 'fila' ? `<span style="background:#E91E63; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🚶 In Fila</span>` : ""}
                    ${p.modalita === 'deliveroo' ? `<span style="background:#2196F3; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🛵 Deliveroo</span>` : ""}
                    ${p.modalita === 'sanmatteo' ? `<span style="background:#FFC107; color:#333; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🎪 Evento</span>` : ""}
                    ${p.modalita === 'tavolo' ? `<span style="background:#4CAF50; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🍽️ Tavolo ${escapeHtml(p.tavoloPreimpostato)}</span>` : ""}
                </div>
                
                <div style="margin-top: 5px; font-weight: normal; font-size: 0.9em; color: #555;">
                    ${p.telefono ? `<div><b>Telefono:</b> ${escapeHtml(p.telefono)}</div>` : ""}
                    ${p.posizione ? `<div><b>Posizione/Indirizzo:</b> ${escapeHtml(p.posizione)}</div>` : ""}
                    ${p.orarioConsegna ? `<div><b>Orario consegna:</b> ${escapeHtml(p.orarioConsegna)}</div>` : ""}
                </div>
            </div>

            <div class="order-body">
                ${piattiCibo.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${escapeHtml(pi.nome)}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiBere.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${escapeHtml(pi.nome)}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiSnack.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${escapeHtml(pi.nome)}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${p.note ? `
                <div style="margin-top:8px;"><i>Note: ${escapeHtml(p.note)}</i></div>
                ${window.settings.noteDestinazioniAbilitate ? `
                    <div style="margin-top:4px; font-size:0.85em;">
                        <b>Invia note a:</b>
                        ${["cucina", "bere", 
                            ...(window.settings.snackAbilitato ? ["snack"] : []),
                            ...(window.settings.extra1Abilitato ? ["extra1"] : []),
                            ...(window.settings.extra2Abilitato ? ["extra2"] : []),
                            ...(window.settings.extra3Abilitato ? ["extra3"] : [])
                        ].map(d => `
                            <label style="margin-right:10px;">
                                <input type="checkbox" class="note-destinazione" data-id="${id}" data-destinazione="${d}" ${p.noteDestinazioni?.includes(d) ? "checked" : ""}>
                                ${d.startsWith('extra') ? (window.nomiRepartiExtra?.[d] || d.charAt(0).toUpperCase() + d.slice(1)) : d.charAt(0).toUpperCase() + d.slice(1)}
                            </label>
                        `).join("")}
                    </div>
                ` : ""}
                ` : ""}
            </div>

            <div class="order-footer">
                <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
                    <span>
                        <b>Totale: €${totale.toFixed(2)}</b>
                        ${p.restoRichiesto && p.restoRichiesto > 0 ? `<span style="margin-left:8px;">(Resto: €${p.restoRichiesto})</span>` : ""}
                    </span>

                    <div style="display:flex; align-items:center; gap:10px;">
                        ${(p.modalita === "deliveroo" || p.modalita === "sanmatteo") ? `
                            <span style="color:#007b00; font-weight:bold; font-size:0.95em;">📦 Asporto (Auto)</span>
                        ` : (p.modalita === "fila" && window.settings.asportoAbilitato) ? `
                            <label>
                                <input type="checkbox" onchange="segnaAsporto('${id}', this.checked)" ${p.asporto ? 'checked' : ''}/> Asporto
                            </label>
                        ` : ""}
                        <label>
                            <select onchange="impostaMetodoPagamento('${id}', this.value)">
                                <option value="contanti" ${p.metodoPagamento === 'contanti' ? 'selected' : ''}>Contanti</option>
                                <option value="pos" ${p.metodoPagamento === 'pos' ? 'selected' : ''}>POS</option>
                                <option value="misto" ${p.metodoPagamento === 'misto' ? 'selected' : ''} style="display:none;">Misto / Separato</option>
                            </select>
                        </label>
                        <button onclick="apriPopupContiSeparatiPerPreordine('${id}')" style="background:#9C27B0; color:white; border:none; padding:6px 10px; border-radius:8px; font-weight:bold; cursor:pointer;">🧮 Dividi</button>
                        <button class="aggiungi" onclick="aggiungiPreordineAlleComande('${id}')">Aggiungi</button>

                    </div>
                </div>
            </div>
            <div>
                ${p.asporto ? `<div style="font-weight:bold; color:#007b00; margin-top:4px;">📦 Asporto</div>` : ""}
                <div style="font-size:0.8em; color:#777; margin-top:4px;">
                    🕒 Preordine arrivato alle ${p.orario || ''}
                </div>
            </div>
        `;
        lista.appendChild(div);
    });

}

async function segnaAsporto(id, checked) {
    if (!window.settings.asportoAbilitato) return;
    const snap = await preordiniRef.child(id).once("value");
    if (!snap.exists()) return;
    await preordiniRef.child(id).update({ asporto: checked });
    notifypreordini(`📦 Preordine ${checked ? "segnato" : "rimosso"} come asporto!`, "info");
}
function impostaMetodoPagamento(id, metodo) {
    preordiniRef.child(id).update({ metodoPagamento: metodo });
}

// ===================== AGGIUNGI PREORDINE COME COMANDA E SCALA INGREDIENTI =====================
async function aggiungiPreordineAlleComande(id) {
    // BUG-48: due casse che premono "Aggiungi" insieme creavano DUE comande. Ora il preordine viene "preso in carico"
    // con una transazione: solo una cassa ci riesce, l'altra riceve un avviso.
    const mioClaim = (typeof uid !== "undefined" && uid ? uid : "cassa") + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
    let p = null;
    const presa = await preordiniRef.child(id).transaction(cur => {
        if (cur === null) return null;                      // (dato non ancora in cache: Firebase riprova con il valore vero)
        if (cur.presoDa && Date.now() - (cur.presoIl || 0) < 120000) return; // già in mano a un'altra cassa → annulla
        cur.presoDa = mioClaim;
        cur.presoIl = Date.now();
        return cur;
    }).catch(() => null);
    if (!presa || !presa.committed || !presa.snapshot.exists() || presa.snapshot.val().presoDa !== mioClaim) {
        notifypreordini("⚠️ Preordine già preso in carico da un'altra cassa (o annullato dal cliente).", "warn");
        return;
    }
    p = presa.snapshot.val();
    delete p.presoDa; delete p.presoIl;
    if (!Array.isArray(p.piatti)) p.piatti = Object.values(p.piatti || {});
    // BUG-63: i nomi arrivano dalla pagina pubblica → niente < > nei testi che finiscono nelle comande
    const pulisci = t => String(t ?? "").replace(/[<>]/g, "");
    p.piatti.forEach(pi => {
        pi.nome = pulisci(pi.nome);
        (pi.varianti || []).forEach(v => { if (v) v.nome = pulisci(v.nome); });
        (pi.contorniScelti || []).forEach(c => { if (c) { c.nome = pulisci(c.nome); (c.varianti || []).forEach(v => { if (v) v.nome = pulisci(v.nome); }); } });
    });
    const rilasciaPreordine = async () => {
        try {
            await preordiniRef.child(id).transaction(cur => {
                if (cur === null) return null;
                if (cur.presoDa !== mioClaim) return;
                cur.presoDa = null; cur.presoIl = null;
                return cur;
            });
        } catch (e) {}
    };

    // 0️⃣ CONTROLLO ASPORTO E COMMENTI IN BASE ALLA MODALITÀ
    let isAsporto = false;
    let commentoAsporto = null;
    let numeroTavolo = "";

    if (p.modalita === "deliveroo") {
        isAsporto = true;
        commentoAsporto = `DELIVEROO (${p.posizione})`;
    } else if (p.modalita === "sanmatteo") {
        isAsporto = true; // Di default asporto
        commentoAsporto = `EVENTO (${p.posizione})`;
    } else if (p.modalita === "fila") {
        isAsporto = p.asporto === true;
        if(isAsporto) commentoAsporto = "ASPORTO";
    } else if (p.modalita === "tavolo") {
        isAsporto = false;
    }

    // 0.5️⃣ RICHIESTA TAVOLO AUTO-COMPILATO O MODALE
    if (p.modalita === "tavolo" && p.tavoloPreimpostato) {
        numeroTavolo = p.tavoloPreimpostato; 
    } else if (window.settings.richiediTavolo && !isAsporto && p.modalita !== "sanmatteo" && p.modalita !== "deliveroo") {
        // Ora include anche p.modalita === "fila", a patto che non sia segnato come asporto!
        numeroTavolo = await new Promise((resolve) => {
            const overlay = document.createElement("div");
            overlay.className = "modal-overlay";
            overlay.style.zIndex = "10005"; 

            const modal = document.createElement("div");
            modal.className = "modal-varianti";
            modal.style.textAlign = "center";
            
            modal.innerHTML = `
                <h3 style="margin-bottom: 15px; color: #333;">🪑 Numero Tavolo</h3>
                <p style="font-size: 0.9em; color: #555; margin-bottom: 15px;">Inserisci il tavolo per il preordine di <b>${escapeHtml(p.nome)}</b></p>
                <input type="text" id="inputTavoloModale" placeholder="Es. 12" style="width: 100%; box-sizing: border-box; padding: 10px; margin-bottom: 20px; border: 1px solid #ccc; border-radius: 6px; font-size: 1.1rem; text-align: center; outline: none;">
                <div class="modal-actions" style="display: flex; gap: 10px;">
                    <button class="btn-chiudi" id="btnAnnullaTavolo" style="flex: 1; margin: 0;">Annulla</button>
                    <button class="btn-salva" id="btnConfermaTavolo" style="flex: 1; margin: 0; background-color: #4CAF50;">Conferma</button>
                </div>
            `;
            
            overlay.appendChild(modal);
            document.body.appendChild(overlay);
            
            // Forza il focus per non dover cliccare sull'input
            setTimeout(() => document.getElementById("inputTavoloModale").focus(), 100);

            document.getElementById("btnAnnullaTavolo").onclick = () => { overlay.remove(); resolve(null); };
            document.getElementById("btnConfermaTavolo").onclick = () => { const val = document.getElementById("inputTavoloModale").value.trim(); overlay.remove(); resolve(val); };
            document.getElementById("inputTavoloModale").addEventListener("keypress", function(event) {
                if (event.key === "Enter") { event.preventDefault(); document.getElementById("btnConfermaTavolo").click(); }
            });
        });

        if (numeroTavolo === null) {
            await rilasciaPreordine();
            notifypreordini("Aggiunta comanda annullata.", "warn");
            return;
        }
    }

    // 1️⃣ Genera numero + lettera per la comanda
    let lettera = "";
    if (p.modalita === "deliveroo" || p.modalita === "sanmatteo") {
        lettera = (window.settings?.letteraPreordini || "D").toUpperCase();
    }
    // BUG-44/BUG-54: il numero viene scelto e verificato libero PRIMA di toccare il magazzino.
    // Con "Comande progressive" ON (e senza lettera) si usa lo stesso contatore della Cassa.
    const numeroLibero = async n => !(await db.ref("comande").orderByChild("numero").equalTo(n).once("value")).exists();
    const prossimoNumeroLibero = async () => {
        for (let tentativo = 0; tentativo < 15; tentativo++) {
            let candidato;
            if (!lettera && window.settings.comandeProgressive) {
                const res = await db.ref("impostazioni/contatoreComande").transaction(c => (c || 0) + 1);
                candidato = String(res.snapshot.val());
            } else {
                const numeroBase = await getProssimoNumero(lettera);
                candidato = lettera ? (numeroBase + tentativo) + lettera : (numeroBase + tentativo).toString();
            }
            if (await numeroLibero(candidato)) return candidato;
        }
        return "";
    };
    let numeroComandaFinale = await prossimoNumeroLibero();
    if (!numeroComandaFinale) {
        await rilasciaPreordine();
        notifypreordini("❌ Impossibile trovare un numero comanda libero.", "error");
        return;
    }

    // 🔥 2️⃣ SCALA INGREDIENTI DAL MAGAZZINO (Come fa la Cassa!)
    // BUG-05: se gli ingredienti non bastano NON si crea la comanda (prima mostrava l'errore ma la creava lo stesso)
    let richiesteMagazzino = null;
    if (typeof calcolaRichiesteDaPiatti === "function" && typeof applicaDecrementiIngredienti === "function") {
        if (!window.menuData) window.menuData = (await db.ref("menu").once("value")).val() || {};
        richiesteMagazzino = calcolaRichiesteDaPiatti(p.piatti || []);
        const resIng = await applicaDecrementiIngredienti(richiesteMagazzino);
        if (!resIng.success) {
            await rilasciaPreordine();
            notifypreordini("❌ Preordine NON accettato: " + (resIng.message || "ingredienti insufficienti"), "error");
            return;
        }
    }
    const restituisciMagazzino = async () => {
        if (!richiesteMagazzino || typeof applicaIncrementoSingolo !== "function") return;
        for (const idIng in richiesteMagazzino.byId) await applicaIncrementoSingolo(idIng, richiesteMagazzino.byId[idIng]);
        const ingData = window.ingredientData || {};
        for (const nomeLow in richiesteMagazzino.byName) {
            const k = Object.keys(ingData).find(x => (ingData[x].nome || "").trim().toLowerCase() === nomeLow);
            if (k) await applicaIncrementoSingolo(k, richiesteMagazzino.byName[nomeLow]);
        }
    };

    // 3️⃣ Usa separaComanda per capire chi deve preparare cosa, dividendo perfettamente i contorni
    const { cibo = [], bere = [], snack = [], extra1 = [], extra2 = [], extra3 = [] } = separaComanda(p.piatti || []);

    // 4️⃣ Stati categorie
    const statoCucina = cibo.length > 0 ? "da fare" : "completato";
    const statoBere = bere.length > 0 ? "da fare" : "completato";
    const statoSnack = snack.length > 0 ? "da fare" : "completato";
    const statoExtra1 = extra1.length > 0 ? "da fare" : "completato";
    const statoExtra2 = extra2.length > 0 ? "da fare" : "completato";
    const statoExtra3 = extra3.length > 0 ? "da fare" : "completato";

    // 5️⃣ noteDestinazioni
    // BUG-37: con le destinazioni spente la nota va a tutti i reparti
    let noteDestinazioni = window.settings.noteDestinazioniAbilitate ? ["cucina"] : ["cucina", "bere", "snack", "extra1", "extra2", "extra3"];
    if (window.settings.noteDestinazioniAbilitate) {
        if (p.noteDestinazioni && p.noteDestinazioni.length > 0) {
            noteDestinazioni = p.noteDestinazioni;
        } else {
            if (bere.length > 0) noteDestinazioni.push("bere");
            if (window.settings.snackAbilitato && snack.length > 0) noteDestinazioni.push("snack");
            if (window.settings.extra1Abilitato && extra1.length > 0) noteDestinazioni.push("extra1");
            if (window.settings.extra2Abilitato && extra2.length > 0) noteDestinazioni.push("extra2");
            if (window.settings.extra3Abilitato && extra3.length > 0) noteDestinazioni.push("extra3");
        }
    }

    // 🔹 AGGIUNTA AUTOMATICA COSTO ASPORTO AI PREORDINI
    if (isAsporto && window.settings.costoAsportoAbilitato) {
        const fee = window.settings.costoAsportoValore || 0;
        if (fee > 0 && !p.piatti.some(i => i.nome === "Costo Asporto")) {
            p.piatti.push({
                nome: "Costo Asporto",
                prezzo: fee,
                quantita: 1,
                categoria: "servizio"
            });
        }
    }

    const metodoPagamento = p.metodoPagamento || "contanti";
    
    // Determina gli importi separati per le statistiche
    let contantiFatti = 0;
    let posFatti = 0;
    
    let totaleComandaCalcolato = 0;
    (p.piatti || []).forEach(pi => {
        if (typeof calcolaPrezzoConSconto === "function") { totaleComandaCalcolato += calcolaPrezzoConSconto(pi, p.piatti); }
        else { totaleComandaCalcolato += (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)) * (pi.quantita || 1); }
    });
    if (p.scontoGlobale) {
        const sg = p.scontoGlobale;
        if (sg.tipo === "gratis") totaleComandaCalcolato = 0;
        else if (sg.tipo === "percentuale") totaleComandaCalcolato -= totaleComandaCalcolato * sg.valore / 100;
        else if (sg.tipo === "fisso") totaleComandaCalcolato -= sg.valore;
        if (totaleComandaCalcolato < 0) totaleComandaCalcolato = 0;
    }
    totaleComandaCalcolato = Math.round(totaleComandaCalcolato * 100) / 100;

    if (metodoPagamento === "misto" && p.importoContanti !== undefined && p.importoPos !== undefined) {
        contantiFatti = p.importoContanti;
        posFatti = p.importoPos;
    } else if (metodoPagamento === "contanti") {
        contantiFatti = totaleComandaCalcolato;
        posFatti = 0;
    } else if (metodoPagamento === "pos") {
        contantiFatti = 0;
        posFatti = totaleComandaCalcolato;
    }

    // 8️⃣ Costruzione oggetto comanda
    const nuovaComanda = {
        numero: numeroComandaFinale,
        tavolo: numeroTavolo.trim(), 
        piatti: p.piatti || [],
        statoCucina,
        statoBere,
        statoSnack,
        statoExtra1,
        statoExtra2,
        statoExtra3,
        timestamp: Date.now(),
        orario: new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }),
        note: p.note || "",
        noteDestinazioni,
        commento: commentoAsporto,
        metodoPagamento: metodoPagamento,
        importoContanti: contantiFatti,  // <--- SALVATO NEL DB
        importoPos: posFatti,            // <--- SALVATO NEL DB
        totale: totaleComandaCalcolato,  // <--- SALVATO NEL DB
        scontoGlobale: p.scontoGlobale || null,
        uidCassiere: (typeof uid !== "undefined" && uid) ? uid : null, // BUG-64: conta nella Classifica Staff
        repartiCoinvolti: Object.entries({ cucina: cibo, bere, snack, extra1, extra2, extra3 }).filter(([, a]) => a.length > 0).map(([r]) => r), // BUG-45 (tracker)
        preordine: true
    };

    // 9️⃣ Il numero è già stato verificato libero prima di scalare il magazzino (BUG-44).
    // BUG-48/BUG-06: il preordine viene tolto SOLO se è ancora in mano a questa cassa (il cliente può averlo annullato)
    const consumato = await preordiniRef.child(id).transaction(cur => {
        if (cur === null) return null;
        if (cur.presoDa !== mioClaim) return;
        return null;
    }).catch(() => null);
    if (!consumato || !consumato.committed) {
        await restituisciMagazzino();
        notifypreordini("⚠️ Il preordine è stato annullato dal cliente o preso da un'altra cassa: comanda non creata.", "warn");
        return;
    }

    // Salvataggio ed eliminazione dal preordine
    let refNuovaComanda;
    try {
        refNuovaComanda = await db.ref("comande").push(nuovaComanda);
    } catch (errPush) {
        await restituisciMagazzino();
        await preordiniRef.child(id).set(p).catch(() => {}); // rimette il preordine in lista
        notifypreordini("❌ Errore creazione comanda: " + errPush.message, "error");
        return;
    }
    // PRE-26: due casse che accettano insieme due preordini diversi possono calcolare lo stesso numero.
    // Dopo il salvataggio si controlla (due volte, a distanza di poco): tiene il numero la comanda con la chiave
    // più vecchia, l'altra passa al primo numero libero.
    try {
        for (let controllo = 0; controllo < 2; controllo++) {
            if (controllo > 0) await new Promise(r => setTimeout(r, 1200));
            const doppi = Object.keys((await db.ref("comande").orderByChild("numero").equalTo(numeroComandaFinale).once("value")).val() || {}).sort();
            if (doppi.length > 1 && doppi[0] !== refNuovaComanda.key) {
                const nuovoNumero = await prossimoNumeroLibero();
                if (nuovoNumero) {
                    await refNuovaComanda.update({ numero: nuovoNumero });
                    numeroComandaFinale = nuovoNumero;
                    nuovaComanda.numero = nuovoNumero;
                }
            }
        }
    } catch (e) { console.warn("Controllo numero doppio non riuscito", e); }

    window.comandeNotificate.delete(id);
    localStorage.setItem("comandeNotificate", JSON.stringify([...window.comandeNotificate]));

    // Stampa automatica comanda se abilitata
    if (window.settings.stampaAutomaticaComande && typeof stampaComanda === "function") {
        const datiDellaStampa = {
            nome: p.nome,
            telefono: p.telefono,
            posizione: p.posizione,
            nomeStand: window.settings.nomeStand,
            restoRichiesto: p.restoRichiesto,
            commento: commentoAsporto,
            scontoGlobale: p.scontoGlobale,
            tavolo: numeroTavolo.trim() // <--- IL TAVOLO VIENE PASSATO ALLA STAMPANTE
        };
        
        stampaComanda(p.piatti || [], numeroComandaFinale, p.note || "", datiDellaStampa);
    }

    notifypreordini(`✅ Preordine ${numeroComandaFinale} confermato!`, "info");
}
async function eliminaPreordine(id) {
    const snap = await preordiniRef.child(id).once("value");
    const nome = snap.exists() ? snap.val().nome : "Sconosciuto";
    
    await preordiniRef.child(id).remove();
    
    if (typeof logAttivita === "function") {
        logAttivita(`Ha eliminato o rifiutato il preordine di "${nome}"`);
    }
    
    if (typeof notifypreordini === "function") {
        notifypreordini("🗑️ Preordine eliminato.", "info");
    }
}
async function getProssimoNumero(lettera) {
    const snap = await db.ref("comande").once("value");
    const data = snap.val() || {};

    let maxNum = 0;
    Object.values(data).forEach(c => {
        if (!c.numero) return;
        if (lettera) {
            const match = c.numero.toString().match(/^(\d+)([A-Za-z])$/);
            if (match && match[2].toUpperCase() === lettera.toUpperCase()) {
                const num = parseInt(match[1], 10);
                if (num > maxNum) maxNum = num;
            }
        } else {
            // Se non c'è lettera, cerchiamo il progressivo numerico puro
            const match = c.numero.toString().match(/^(\d+)$/);
            if (match) {
                const num = parseInt(match[1], 10);
                if (num > maxNum) maxNum = num;
            }
        }
    });
    return maxNum + 1;
}
window.aggiungiVeloceCarrello = function(id) {
    const piatto = menuItems[id];
    if (!piatto) return;
    
    carrelloCliente.push({
        id: id,
        nome: piatto.nome,
        prezzo: piatto.prezzo, // 🔥 Usiamo sempre il prezzo puro per permettere i calcoli 3x2
        sconto: piatto.sconto || null, // 🔥 Fondamentale per i 3x2
        categoria: piatto.categoria,
        ingredienti: piatto.ingredienti ? JSON.parse(JSON.stringify(piatto.ingredienti)) : [],
        varianti: [], 
        contorniScelti: [],
        extraPrezzo: 0,
        quantita: 1,
        maxVariantiGratis: piatto.maxVariantiGratis || 0,
        tags: piatto.tags || {}
    });
    
    if (typeof aggiornaRiepilogoCarrelloUI === "function") aggiornaRiepilogoCarrelloUI();
};
// ================================================================
// ========== 3️⃣ PARTE CLIENTI (pagina preordina.html) ============
// ================================================================
let totale = 0;
let menuItems = {};
async function initPreordiniClienti() {
    // 🔹 Controllo impostazioni preordini
    const snapImpostazioni = await db.ref("impostazioni/preordiniAbilitati").once("value");
    const preordiniAbilitati = snapImpostazioni.val() === true; // BUG-58: l'Admin li mostra OFF se la chiave non esiste
    window.settings.preordiniAbilitati = preordiniAbilitati;

    const inviaBtn = document.getElementById("inviaPreordineBtn");
    const menuDiv = document.getElementById("menuClienti");
    const orarioConsegnaInput = document.getElementById("orarioConsegnaCliente");


    if (menuDiv) menuDiv.style.visibility = "visible";

    aggiornaBottoneInvioCliente(); // BUG-115
    if (!preordiniAbilitati) {
        if (menuDiv) menuDiv.innerHTML = "<p>I preordini sono disabilitati.</p>";
    } else {
        if (menuDiv) menuDiv.innerHTML = "";
    }
  if (!menuDiv) return;

  totale = 0;

  // 🔹 Applica tema dal DB prima di mostrare tutto
  applicaTemaDaDatabase();
    // BUG-61 (IMP-15): "Telefono obbligatorio nei preordini" letto in tempo reale e usato davvero
    db.ref("impostazioni/preordiniRichiediInfo").on("value", snapInfo => {
        window.settings.preordiniRichiediInfo = snapInfo.exists() && snapInfo.val() === true;
        aggiornaCampoTelefonoRichiesto();
    });
   

    // 🟢 AGGIUNGI QUESTE DUE RIGHE ESATTAMENTE QUI:
    const snapExtra = await db.ref("impostazioni/sistemaExtraAbilitato").once("value");
    window.settings.sistemaExtraAbilitato = snapExtra.exists() ? snapExtra.val() : true;
    // FAI CAPIRE A PREORDINI SE LE COMBO SONO ON O OFF
    const snapCombo = await db.ref("impostazioni/piattiComboAbilitati").once("value");
    window.settings.piattiComboAbilitati = snapCombo.exists() ? snapCombo.val() : false;

  // Carica menù
   Promise.all([
        db.ref("menu").once("value"),
        db.ref("ingredienti").once("value"),
        db.ref("impostazioni").once("value")
    ]).then(([snapMenu, snapIngredienti, snapImp]) => {
        const imp = snapImp.val() || {};
        
        // Salviamo subito in memoria globale per i controlli istantanei
        window.menuPreordini = snapMenu.val() || {};
        window.ingredientiPreordini = snapIngredienti.val() || {};
        window.repartiChiusi = imp.chiusuraServizio?.abilitato === true ? (imp.chiusuraServizio.chiusi || {}) : {}; // BUG-98
        
        // N9: prima il cliente aveva sempre 30 s, qualunque fosse "tempoAnnullamento". Max 55 s: le regole permettono la cancellazione entro 60 s.
        window.settings.tempoAnnullamento = Math.min(Math.max(parseInt(imp.tempoAnnullamento, 10) || 30, 5), 55);
        window.settings.snackAbilitato = imp.snackAbilitato === true;
        window.settings.extra1Abilitato = imp.extra1Abilitato === true;
        window.settings.extra2Abilitato = imp.extra2Abilitato === true;
        window.settings.extra3Abilitato = imp.extra3Abilitato === true;
        window.nomiRepartiExtra = imp.nomiRepartiExtra || {};

        const menuData = window.menuPreordini;
        const ingredientiDB = window.ingredientiPreordini;
        ingredientiGlobali = ingredientiDB;
        menuDiv.innerHTML = "";

        // Ordina le chiavi dei menuItems includendo dinamicamente gli Extra abilitati
        // BUG-60 / BUG-53 (CLI-17, CLI-27): in cassa si vendono anche i piatti dei reparti Extra spenti (vanno nel
        // reparto di fallback) e quelli con categorie personalizzate (Fritti, Dolci, nome del reparto…): online uguale.
        const categorieOrdine = ["cibi", "snack", "bevande", "extra1", "extra2", "extra3"];
        Object.values(menuData || {}).forEach(i => {
            let c = (i.categoria || "cibi").toLowerCase();
            if (c === "cibo") c = "cibi";
            if (c !== "servizio" && !categorieOrdine.includes(c)) categorieOrdine.push(c);
        });

        menuItems = Object.fromEntries(
            Object.entries(menuData).sort(([, a], [, b]) => {
                const catA = (a.categoria || "cibi").toLowerCase();
                const catB = (b.categoria || "cibi").toLowerCase();
                return categorieOrdine.indexOf(catA) - categorieOrdine.indexOf(catB);
            })
        );

    categorieOrdine.forEach(cat => {
        const items = Object.entries(menuItems).filter(([id, i]) => {
            let itemCat = (i.categoria || "cibi").toLowerCase();
            if (itemCat === "cibo") itemCat = "cibi"; // Normalizza il nome
            return itemCat === cat;
        });
        
        if (items.length === 0) return;

        // Titolo categoria
        const titoloDiv = document.createElement("div");
        titoloDiv.className = "categoria-titolo";
        
        // Imposta il nome giusto o personalizzato
        let nomeCat = cat === "cibi" ? "Cibo" : cat.charAt(0).toUpperCase() + cat.slice(1);
        if (cat === "extra1" && window.nomiRepartiExtra?.extra1) nomeCat = window.nomiRepartiExtra.extra1;
        if (cat === "extra2" && window.nomiRepartiExtra?.extra2) nomeCat = window.nomiRepartiExtra.extra2;
        if (cat === "extra3" && window.nomiRepartiExtra?.extra3) nomeCat = window.nomiRepartiExtra.extra3;
        
        titoloDiv.innerHTML = `<h3>${nomeCat}</h3>`;
        menuDiv.appendChild(titoloDiv);


        // Piatti della categoria
        items.forEach(([id, item]) => {
            
           const piattoBloccato = item.bloccato === true;
            let ingredientiEsauriti = false;
            if (item.ingredienti) {
                for (const ing of item.ingredienti) {
                    const dbIng = ingredientiDB[ing.id];
                    if (dbIng && dbIng.disponibile === false) {
                        ingredientiEsauriti = true;
                        break;
                    }
                }
            }

            // GESTIONE CHIUSURA AL PRIMO CARICAMENTO
            let ctg = (item.categoria || "cibi").toLowerCase().trim();
            const lE1 = (window.nomiRepartiExtra?.extra1 || "").toLowerCase().trim();
            const lE2 = (window.nomiRepartiExtra?.extra2 || "").toLowerCase().trim();
            const lE3 = (window.nomiRepartiExtra?.extra3 || "").toLowerCase().trim();
            
            let repMatch = "cucina";
            if (ctg === "bevande") repMatch = "bere";
            else if (ctg === "snack" || ctg.includes("fritti")) repMatch = "snack";
            else if (ctg === "extra1" || ctg === "risto" || (lE1 && ctg === lE1)) repMatch = "extra1";
            else if (ctg === "extra2" || (lE2 && ctg === lE2)) repMatch = "extra2";
            else if (ctg === "extra3" || (lE3 && ctg === lE3)) repMatch = "extra3";
            else repMatch = "cucina";

            let isChiuso = false;
            if (window.parent && window.parent.repartiChiusi && window.parent.repartiChiusi[repMatch] === true) {
                isChiuso = true;
            } else if (window.repartiChiusi && window.repartiChiusi[repMatch] === true) {
                isChiuso = true;
            }

            const esaurito = piattoBloccato || ingredientiEsauriti || isChiuso;

            // Crea il contenitore principale
            const riga = document.createElement("div");
            riga.className = "menu-item";
            riga.dataset.tags = JSON.stringify(item.tags || {});
            
            // Salviamo lo stato di visibilità nel box stesso
            riga.dataset.visibilePreordini = item.visibilePreordini === false ? "false" : "true";
            
            // Se nascosto dall'admin, lo rendiamo invisibile subito
            if (item.visibilePreordini === false) {
                riga.style.display = "none";
            }

            if (esaurito) riga.classList.add("esaurito");
            
            const topDiv = document.createElement("div");
            topDiv.className = "menu-item-top";
            topDiv.style.display = "flex";
            topDiv.style.justifyContent = "center";
            topDiv.style.alignItems = "center";
            topDiv.style.position = "relative";
            topDiv.style.minHeight = "35px";
            
            const prezzoHtml = item.sconto && item.sconto.tipo === "percentuale"
                ? `<span style="text-align: right; display:inline-block;">
                    <span style="text-decoration: line-through; color:#888; font-size: 0.9em;">€${item.prezzo.toFixed(2)}</span><br>
                    <span style="font-weight:bold; color:#d9534f;">€${(item.prezzo * (1 - item.sconto.valore / 100)).toFixed(2)}</span>
                   </span>`
                : `<span>€${item.prezzo.toFixed(2)}</span>`;
            
            const badgesHtml = typeof generaBadgeDiete === "function" ? generaBadgeDiete(item) : "";

            topDiv.innerHTML = `
                <span class="piatto-nome" style="font-weight:bold; text-align:center; padding:0 50px;">
                    ${item.nome} <div style="margin-top:4px;">${badgesHtml}</div>
                </span>
                <span class="piatto-prezzo" style="position:absolute; right:0; top:50%; transform:translateY(-50%);">${prezzoHtml}</span>
            `;
            
            // Applica subito l'etichetta al primo caricamento se è chiuso
            if (esaurito) {
                topDiv.innerHTML += `<span class="piatto-esaurito-label" style="position:absolute; left:0; top:50%; transform:translateY(-50%); margin-left: 10px; color: #b30000; font-size: 0.85em; font-weight: bold;">${isChiuso ? "🛑 Chiuso" : "❌ Finito"}</span>`;
            }

            let dettagliDiv = "";
            if (item.sconto) {
                dettagliDiv += `<div class="piatto-sconto" style="color:#d9534f; text-align:center; font-weight:bold; font-size:0.85em; margin-bottom: 5px;">
                    ${item.sconto.tipo === "percentuale" ? `${item.sconto.valore}% di sconto`
                    : item.sconto.tipo === "x_paga_y" ? `Prendi ${item.sconto.valore.x} Paga ${item.sconto.valore.y}`
                    : item.sconto.tipo === "x_paga_y_fisso" ? `Prendi ${item.sconto.valore.x} Paga €${item.sconto.valore.y.toFixed(2)}` : ""}
                </div>`;
            }
            if (item.ingredienti && item.ingredienti.length) {
                dettagliDiv += `<div class="piatto-ingredienti" style="text-align:center; font-size:0.85em; color:#555; margin-bottom: 10px;">
                    ${item.ingredienti.map(i => `${i.nome}${i.qtyPerUnit ? ` (${i.qtyPerUnit}${i.unita||""})`:""}`).join(", ")}
                </div>`;
            }
            
            let clickAction = "";
            if (item.isCombo && window.settings.piattiComboAbilitati) {
                clickAction = `apriPopupComboCliente('${id}')`; 
            } else {
                clickAction = `aggiungiVeloceCarrello('${id}')`; 
            }
            
            const btnHtml = `
                <button id="btn-add-${id}" style="width: 100%; padding: 8px; border-radius: 8px; border: 1.5px solid ${esaurito ? (isChiuso ? '#90a4ae' : '#ccc') : '#4CAF50'}; background: ${isChiuso ? '#eceff1' : 'transparent'}; color: ${esaurito ? (isChiuso ? '#78909c' : '#aaa') : '#4CAF50'}; cursor: ${esaurito ? 'not-allowed' : 'pointer'}; font-weight: bold; transition: all 0.3s ease;" 
                    onclick="${clickAction}" ${esaurito ? "disabled" : ""}>
                    ${esaurito ? (isChiuso ? "🛑 Chiuso" : "❌ Esaurito") : "+ Aggiungi"}
                </button>`;
            
            // Assemblaggio finale
            riga.appendChild(topDiv);
            riga.insertAdjacentHTML('beforeend', dettagliDiv);
            riga.insertAdjacentHTML('beforeend', btnHtml);
            
            menuDiv.appendChild(riga);
        });

    });

    document.querySelectorAll("select[data-id]").forEach(inp => {
      inp.addEventListener("change", aggiornaTotale);

    });
    menuDiv.style.visibility = "visible";
       // === INIZIO LOGICA FILTRI DIETE ===
    const filtriContainer = document.getElementById("filtriDiete");
    if (filtriContainer) {
        filtriContainer.style.display = "flex";

        document.querySelectorAll('.diet-filter-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                // Grafica dei bottoni
                document.querySelectorAll('.diet-filter-btn').forEach(b => b.classList.remove('active'));
                e.target.classList.add('active');
                
                const filter = e.target.dataset.filter;
                
                // Filtra le singole righe dei piatti
                document.querySelectorAll('.menu-item').forEach(riga => {
                    // Controlla prima se l'admin ha nascosto il piatto globalmente
                    const isVisibleAdmin = riga.dataset.visibilePreordini !== "false";
                    if (!isVisibleAdmin) {
                        riga.style.display = 'none';
                        return; // Se è nascosto dall'Admin, ignora i filtri dieta e tienilo nascosto
                    }

                    if (filter === 'all') {
                        riga.style.display = 'block'; 
                    } else {
                        const tags = JSON.parse(riga.dataset.tags || '{}');
                        if (tags[filter]) {
                            riga.style.display = 'block'; 
                        } else {
                            riga.style.display = 'none';
                        }
                    }
                });
                
                // Nascondi i titoli delle categorie se rimangono vuote
                document.querySelectorAll('.categoria-titolo').forEach(titolo => {
                    let hasVisible = false;
                    let next = titolo.nextElementSibling;
                    while(next && next.classList.contains('menu-item')) {
                        if (next.style.display !== 'none') {
                            hasVisible = true;
                            break;
                        }
                        next = next.nextElementSibling;
                    }
                    titolo.style.display = hasVisible ? 'block' : 'none';
                });
            });
        });
    }
    
  });
    const telefonoInput = document.getElementById("telefonoCliente");
    telefonoInput.addEventListener("input", () => {
        let val = telefonoInput.value.replace(/\D/g, ""); // solo numeri
        if (val.length <= 8) val = val.replace(/(\d{4})(\d{1,4})/, "$1 $2");
        else val = val.replace(/(\d{3})(\d{3})(\d{1,4})/, "$1 $2 $3");
        telefonoInput.value = val.trim();
    });

    // 🔹 ESTRAZIONE MODALITA DAL LINK (Es: ?mode=deliveroo)
    const urlParams = new URLSearchParams(window.location.search);
    const mode = urlParams.get('mode') || 'fila'; 
    window.currentPreorderMode = mode;
    const tavoloPreimpostato = urlParams.get('t');

    // 🔹 CONTROLLO BLOCCO DELLA SINGOLA MODALITÀ DALL'ADMIN
    db.ref("impostazioni/modPreordini/" + mode).on("value", snap => {
        const modeEnabled = snap.exists() ? snap.val() : false;
        
        window.__modoPreordineAttivo = !!modeEnabled;
        aggiornaBottoneInvioCliente(); // BUG-115
    });

    // 🔹 AUTO-CONFIGURAZIONE DELL'INTERFACCIA CLIENTE IN BASE ALLA MODALITÀ
    const nomeInp = document.getElementById("nomeCliente");
    const telWrap = document.getElementById("telefonoWrapper");
    const posWrap = document.getElementById("posizioneWrapper");
    const posInp = document.getElementById("posizioneCliente");
    const oraWrap = document.getElementById("orarioConsegnaWrapper");

    // Rimuoviamo eventuali box informativi vecchi per pulizia
    const oldBox = document.getElementById("tavoloInfoBox");
    if(oldBox) oldBox.remove();

    if (mode === "fila") {
        nomeInp.placeholder = "Il tuo Nome";
        telWrap.style.display = "none";
        posWrap.style.display = "none";
        oraWrap.style.display = "none";
    } else if (mode === "deliveroo") {
        nomeInp.placeholder = "Nome e Cognome";
        telWrap.style.display = "block";
        posWrap.style.display = "block";
        posInp.placeholder = "Indirizzo di consegna completo";
        oraWrap.style.display = "flex";
        document.getElementById("orarioLabel").innerText = "Orario di consegna:";
    } else if (mode === "sanmatteo") {
        nomeInp.placeholder = "Il tuo Nome";
        telWrap.style.display = "block";
        posWrap.style.display = "block";
        posInp.placeholder = "Postazione (Es. Palco, Stand 3...)";
        oraWrap.style.display = "flex";
        document.getElementById("orarioLabel").innerText = "Orario desiderato:";
    } else if (mode === "tavolo") {
        nomeInp.placeholder = "Il tuo Nome";
        telWrap.style.display = "none";
        posWrap.style.display = "none";
        oraWrap.style.display = "none";
        // Box informativo di sicurezza per il tavolo (Si adatterà ai temi col CSS)
        const infoBox = document.createElement("div");
        infoBox.id = "tavoloInfoBox";
        infoBox.innerHTML = tavoloPreimpostato
            ? `🍽️ Stai ordinando per il <b>Tavolo ${escapeHtml(tavoloPreimpostato)}</b>. Ti porteremo tutto noi!`
            : `⚠️ Link del tavolo non valido: inquadra di nuovo il QR code che trovi sul tavolo.`; // BUG-53
        document.getElementById("campiDinamiciWrapper").prepend(infoBox);
    }
    aggiornaCampoTelefonoRichiesto(); // BUG-61
    // Permette al cliente di cancellare un piatto se ci ha ripensato
    function rimuoviDalCarrello(index) {
        carrelloCliente.splice(index, 1);
        aggiornaRiepilogoCarrelloUI();
    }
    // Listener combinato ingredienti + bloccato
    // Motore unificato per bloccare/sbloccare i tasti
    // Listener combinato ingredienti + bloccato + VISIBILITÀ
    // Motore unificato per gestire in realtime la UI del menu
    window.aggiornaDisponibilitaPiatti = function() {
        const menuData = window.menuPreordini || {};
        const ingredientiDB = window.ingredientiPreordini || {};

        // Capiamo qual è il filtro dieta attualmente attivo dal cliente
        const activeFilterBtn = document.querySelector('.diet-filter-btn.active');
        const currentFilter = activeFilterBtn ? activeFilterBtn.dataset.filter : 'all';

        document.querySelectorAll(".menu-item").forEach(riga => {
            // TROVA IL BOTTONE TRAMITE ID FISSO (METODO INFALLIBILE)
            const btnAggiungi = riga.querySelector("button[id^='btn-add-']");
            const labelEsaurito = riga.querySelector(".piatto-esaurito-label");
            if (!btnAggiungi) return;

            const id = btnAggiungi.id.replace("btn-add-", "");
            const item = menuData[id];
            if (!item) return;

            // --- 0. AGGIORNAMENTO VISIBILITA' REALTIME ---
            riga.dataset.visibilePreordini = item.visibilePreordini === false ? "false" : "true";
            
            let passaFiltro = false;
            if (currentFilter === 'all') {
                passaFiltro = true;
            } else {
                const tags = JSON.parse(riga.dataset.tags || '{}');
                passaFiltro = !!tags[currentFilter];
            }
            
            // Applica il display combinato (Admin + Filtro Dieta)
            riga.style.display = (item.visibilePreordini !== false && passaFiltro) ? 'block' : 'none';

            // --- 1. Determina se il piatto è esaurito ---
            let esaurito = item.bloccato === true;
            if (item.ingredienti) {
                for (const ing of item.ingredienti) {
                    const dbIng = ingredientiDB[ing.id];
                    if (dbIng && dbIng.disponibile === false) {
                        esaurito = true;
                        break;
                    }
                }
            }

            // 2. Controllo Chiusura Reparto
            let ctg = (item.categoria || "cibi").toLowerCase().trim();
            const lE1 = (window.nomiRepartiExtra?.extra1 || "").toLowerCase().trim();
            const lE2 = (window.nomiRepartiExtra?.extra2 || "").toLowerCase().trim();
            const lE3 = (window.nomiRepartiExtra?.extra3 || "").toLowerCase().trim();
            
            let repMatch = "cucina";
            if (ctg === "bevande") repMatch = "bere";
            else if (ctg === "snack" || ctg.includes("fritti")) repMatch = "snack";
            else if (ctg === "extra1" || ctg === "risto" || (lE1 && ctg === lE1)) repMatch = "extra1";
            else if (ctg === "extra2" || (lE2 && ctg === lE2)) repMatch = "extra2";
            else if (ctg === "extra3" || (lE3 && ctg === lE3)) repMatch = "extra3";
            else repMatch = "cucina";

            let isChiuso = false;
            if (window.parent && window.parent.repartiChiusi && window.parent.repartiChiusi[repMatch] === true) {
                isChiuso = true;
            } else if (window.repartiChiusi && window.repartiChiusi[repMatch] === true) {
                isChiuso = true;
            }

            if (isChiuso) esaurito = true;

            // 3. Aggiornamento Grafico Bottone in tempo reale
            if (esaurito) {
                riga.classList.add("esaurito");
                btnAggiungi.disabled = true;
                btnAggiungi.style.background = isChiuso ? "#eceff1" : "#e0e0e0";
                btnAggiungi.style.color = isChiuso ? "#78909c" : "#999";
                btnAggiungi.style.border = isChiuso ? "2px dashed #90a4ae" : "none";
                btnAggiungi.style.cursor = "not-allowed";
                btnAggiungi.innerText = isChiuso ? "🛑 Chiuso" : "Esaurito";

                if (!labelEsaurito) {
                    const topDiv = riga.querySelector(".menu-item-top");
                    if (topDiv) {
                        const span = document.createElement("span");
                        span.className = "piatto-esaurito-label";
                        span.innerText = isChiuso ? "🛑 Chiuso" : "❌ Finito";
                        span.style.cssText = "position:absolute; left:0; top:50%; transform:translateY(-50%); margin-left: 10px; color: #b30000; font-size: 0.85em; font-weight: bold;";
                        topDiv.appendChild(span);
                    }
                } else {
                    labelEsaurito.innerText = isChiuso ? "🛑 Chiuso" : "❌ Finito";
                }
            } else {
                riga.classList.remove("esaurito");
                btnAggiungi.disabled = false;
                btnAggiungi.style.background = "transparent";
                btnAggiungi.style.color = "#4CAF50";
                btnAggiungi.style.border = "2px solid #4CAF50";
                btnAggiungi.style.cursor = "pointer";
                btnAggiungi.innerText = "+ Aggiungi";

                if (labelEsaurito) labelEsaurito.remove();
            }
        });

        // 4. Aggiorna in realtime anche i titoli delle categorie se si svuotano/riempiono
        document.querySelectorAll('.categoria-titolo').forEach(titolo => {
            let hasVisible = false;
            let next = titolo.nextElementSibling;
            while(next && next.classList.contains('menu-item')) {
                if (next.style.display !== 'none') {
                    hasVisible = true;
                    break;
                }
                next = next.nextElementSibling;
            }
            titolo.style.display = hasVisible ? 'block' : 'none';
        });

        if (typeof aggiornaRiepilogoCarrelloUI === "function") {
            aggiornaRiepilogoCarrelloUI();
        }
    };

    // BUG-105 (SCO-08): prezzo e sconto mostrati sulle schede dei piatti seguono il menu attuale
    const aggiornaPrezziClienti = menuNuovo => {
        for (const id in menuItems) {
            const nuovo = menuNuovo[id];
            if (!nuovo) continue;
            const vecchio = menuItems[id];
            if (vecchio.prezzo === nuovo.prezzo && JSON.stringify(vecchio.sconto || null) === JSON.stringify(nuovo.sconto || null)) continue;
            menuItems[id] = { ...vecchio, prezzo: nuovo.prezzo, sconto: nuovo.sconto || null };
            const item = menuItems[id];
            const riga = document.getElementById("btn-add-" + id)?.closest(".menu-item");
            if (!riga) continue;
            const spanPrezzo = riga.querySelector(".piatto-prezzo");
            if (spanPrezzo) spanPrezzo.innerHTML = item.sconto && item.sconto.tipo === "percentuale"
                ? `<span style="text-align: right; display:inline-block;">
                    <span style="text-decoration: line-through; color:#888; font-size: 0.9em;">€${Number(item.prezzo).toFixed(2)}</span><br>
                    <span style="font-weight:bold; color:#d9534f;">€${(item.prezzo * (1 - item.sconto.valore / 100)).toFixed(2)}</span>
                   </span>`
                : `<span>€${Number(item.prezzo).toFixed(2)}</span>`;
            let divSconto = riga.querySelector(".piatto-sconto");
            const testoSconto = !item.sconto ? "" : item.sconto.tipo === "percentuale" ? `${item.sconto.valore}% di sconto`
                : item.sconto.tipo === "x_paga_y" ? `Prendi ${item.sconto.valore.x} Paga ${item.sconto.valore.y}`
                : item.sconto.tipo === "x_paga_y_fisso" ? `Prendi ${item.sconto.valore.x} Paga €${Number(item.sconto.valore.y).toFixed(2)}` : "";
            if (!testoSconto && divSconto) divSconto.remove();
            else if (testoSconto) {
                if (!divSconto) {
                    divSconto = document.createElement("div");
                    divSconto.className = "piatto-sconto";
                    divSconto.style.cssText = "color:#d9534f; text-align:center; font-weight:bold; font-size:0.85em; margin-bottom: 5px;";
                    riga.querySelector(".menu-item-top")?.after(divSconto);
                }
                divSconto.textContent = testoSconto;
            }
        }
    };

    // Listener realtime combinato che si basa sulla memoria globale!
    db.ref("menu").on("value", snapMenu => {
        window.menuPreordini = snapMenu.val() || {};
        aggiornaPrezziClienti(window.menuPreordini); // BUG-105
        if (typeof window.aggiornaDisponibilitaPiatti === "function") {
            window.aggiornaDisponibilitaPiatti();
        }
    });

    db.ref("ingredienti").on("value", snapIng => {
        window.ingredientiPreordini = snapIng.val() || {};
        if (typeof window.aggiornaDisponibilitaPiatti === "function") {
            window.aggiornaDisponibilitaPiatti();
        }
    });
    window.aggiungiVeloceCarrello = function(id) {
    const piatto = menuItems[id];
    if (!piatto) return;
    
    carrelloCliente.push({
        id: id,
        nome: piatto.nome,
        prezzo: piatto.prezzo, // 🔥 Usiamo sempre il prezzo puro per permettere i calcoli 3x2
        sconto: piatto.sconto || null, // 🔥 Fondamentale per i 3x2
        categoria: piatto.categoria,
        ingredienti: piatto.ingredienti ? JSON.parse(JSON.stringify(piatto.ingredienti)) : [],
        varianti: [], 
        contorniScelti: [],
        extraPrezzo: 0,
        quantita: 1,
        maxVariantiGratis: piatto.maxVariantiGratis || 0,
        tags: piatto.tags || {}
    });
    
    if (typeof aggiornaRiepilogoCarrelloUI === "function") aggiornaRiepilogoCarrelloUI();
};


  // ASSICURATI DI AVERE QUESTA MATEMATICA SUL LATO CLIENTI PER GLI SCONTI!
    function calcolaPrezzoPreordine(piatto) { 
        const q = piatto.quantita || 1; 
        const prezzoBaseEExtra = (piatto.prezzo + (piatto.extraPrezzo || 0));
    
        if (!piatto.sconto) return prezzoBaseEExtra * q;
    
        if (piatto.sconto.tipo === "percentuale") {
            return prezzoBaseEExtra * q * (1 - piatto.sconto.valore/100);
        } else if (piatto.sconto.tipo === "x_paga_y") {
            const x = parseInt(piatto.sconto.valore.x);
            const y = parseInt(piatto.sconto.valore.y);
            return (Math.floor(q / x) * y + (q % x)) * prezzoBaseEExtra;
        } else if (piatto.sconto.tipo === "x_paga_y_fisso") {
            const x = parseInt(piatto.sconto.valore.x);
            const y = parseFloat(piatto.sconto.valore.y);
            return (Math.floor(q / x) * y) + (q % x) * prezzoBaseEExtra;
        }
        return prezzoBaseEExtra * q;
    }

  // 🔹 Disabilita "resto richiesto" se spunta "soldi giusti"
  const checkSoldi = document.getElementById("soldiGiusti");
  const inputResto = document.getElementById("restoRichiesto");
    checkSoldi.addEventListener("change", () => {
        inputResto.disabled = checkSoldi.checked;
        if (checkSoldi.checked) inputResto.value = "";
    });

    // 🔹 Accetta solo numeri
    inputResto.addEventListener("input", () => {
        inputResto.value = inputResto.value.replace(/[^0-9.]/g, "");
    });
  checkSoldi.addEventListener("change", () => {
    inputResto.disabled = checkSoldi.checked;
    if (checkSoldi.checked) inputResto.value = "";
  });

  // Invia preordine
  if (!inviaBtn) return;

    inviaBtn.onclick = async () => {
        if (!window.settings.preordiniAbilitati) {
            notifypreordini("⚠ Il sistema dei preordini è disabilitato.", "warn");
            return;
        }

        const nome = document.getElementById("nomeCliente").value.trim();
        const note = document.getElementById("noteCliente").value.trim();
        const haSoldiGiusti = document.getElementById("soldiGiusti").checked;
        const restoRichiesto = parseFloat(document.getElementById("restoRichiesto").value || 0);

        if (!nome) { notifypreordini("⚠ Inserisci il tuo nome!", "warn"); return; }

       // VALIDAZIONE IN BASE ALLA MODALITÀ
        const telValue = document.getElementById("telefonoCliente").value.trim();
        const telPuro = telValue.replace(/\D/g, ""); // Solo i numeri effettivi

        if (window.currentPreorderMode === "deliveroo") {
            if (!telValue || telPuro.length < 8) { notifypreordini("⚠ Inserisci un numero di telefono valido (min. 8 cifre)!", "warn"); return; }
            if (document.getElementById("posizioneCliente").value.trim().length < 5) { notifypreordini("⚠ Inserisci un indirizzo di consegna completo e valido!", "warn"); return; }
            if (!document.getElementById("orarioConsegnaCliente").value.trim()) { notifypreordini("⚠ Inserisci l'orario desiderato!", "warn"); return; }
        } else if (window.currentPreorderMode === "sanmatteo") {
            if (!telValue || telPuro.length < 8) { notifypreordini("⚠ Inserisci un numero di telefono valido (min. 8 cifre)!", "warn"); return; }
            if (document.getElementById("posizioneCliente").value.trim().length < 2) { notifypreordini("⚠ Inserisci una postazione valida!", "warn"); return; }
            if (!document.getElementById("orarioConsegnaCliente").value.trim()) { notifypreordini("⚠ Inserisci l'orario desiderato!", "warn"); return; }
        } else if (window.settings.preordiniRichiediInfo === true) {
            // BUG-61: telefono obbligatorio anche in Fila e al Tavolo
            if (!telValue || telPuro.length < 8) { notifypreordini("⚠ Inserisci un numero di telefono valido (min. 8 cifre)!", "warn"); return; }
        }

        const piatti = carrelloCliente.map(c => {
            return {
                id: c.id || null, sconto: c.sconto || null, tags: c.tags || null, // BUG-07: prima sconto e tag andavano persi
                nome: c.nome, prezzo: c.prezzo, extraPrezzo: c.extraPrezzo || 0, varianti: c.varianti || [],
                contorniScelti: c.contorniScelti || [], ingredienti: c.ingredienti || [], quantita: 1, categoria: c.categoria, isCombo: c.isCombo || false, maxVariantiGratis: c.maxVariantiGratis || 0
            };
        });

        if (piatti.length === 0) { notifypreordini("⚠ Il carrello è vuoto!", "warn"); return; }
        if (window.currentPreorderMode === "tavolo" && !new URLSearchParams(window.location.search).get('t')) {
            notifypreordini("⚠ Link del tavolo non valido: inquadra di nuovo il QR code del tavolo.", "warn"); return; // BUG-53
        }
        // N10: il menu della pagina era quello caricato all'apertura. Prima di inviare si rilegge: piatti bloccati
        // o con ingredienti finiti non partono e prezzo/sconto sono quelli attuali.
        try {
            const [snapMenuNow, snapIngNow] = await Promise.all([db.ref("menu").once("value"), db.ref("ingredienti").once("value")]);
            const menuNow = snapMenuNow.val() || {}, ingNow = snapIngNow.val() || {};
            for (const pz of piatti) {
                if (!pz.id) continue;
                const m = menuNow[pz.id];
                const finito = m && (m.ingredienti || []).some(ing => ing && ing.id && ingNow[ing.id] &&
                    (ingNow[ing.id].disponibile === false || ingNow[ing.id].rimanente === 0));
                if (!m || m.bloccato || finito) {
                    notifypreordini(`⚠ "${pz.nome}" non è più disponibile: toglilo dal carrello.`, "warn");
                    return;
                }
                pz.prezzo = Number(m.prezzo) || 0;
                pz.sconto = m.sconto || null;
            }
        } catch (e) { console.warn("Controllo menu prima dell'invio non riuscito", e); }
        if (!haSoldiGiusti && (isNaN(restoRichiesto) || restoRichiesto <= 0)) { notifypreordini("⚠ Devi indicare soldi giusti o il resto!", "warn"); return; }

        // ================= POPUP DI RIEPILOGO =================
        let html = `<p><b>Nome:</b> ${escapeHtml(nome)}</p>`; // BUG-124: nel riepilogo i testi scritti dal cliente (e il tavolo del link) restano testo
        if (window.currentPreorderMode === "deliveroo") {
            html += `<p><b>Telefono:</b> ${escapeHtml(document.getElementById("telefonoCliente").value)}</p>`;
            html += `<p><b>Indirizzo:</b> ${escapeHtml(document.getElementById("posizioneCliente").value)}</p>`;
            html += `<p><b>Consegna per le:</b> ${escapeHtml(document.getElementById("orarioConsegnaCliente").value)}</p>`;
        } else if (window.currentPreorderMode === "sanmatteo") {
            html += `<p><b>Telefono:</b> ${escapeHtml(document.getElementById("telefonoCliente").value)}</p>`;
            html += `<p><b>Postazione:</b> ${escapeHtml(document.getElementById("posizioneCliente").value)}</p>`;
            html += `<p><b>Orario:</b> ${escapeHtml(document.getElementById("orarioConsegnaCliente").value)}</p>`;
        } else if (window.currentPreorderMode === "tavolo") {
            const urlP = new URLSearchParams(window.location.search);
            html += `<p><b>Tavolo:</b> ${escapeHtml(urlP.get('t'))}</p>`;
        }
        if (!telefonoRichiestoDallaModalita() && window.settings.preordiniRichiediInfo === true) {
            html += `<p><b>Telefono:</b> ${escapeHtml(telValue)}</p>`; // BUG-61
        }

        html += `<hr><h3>Piatti</h3>`;
        piatti.forEach(p => { html += `<div>${p.quantita}× ${escapeHtml(p.nome)} — €${p.prezzo.toFixed(2)}</div>`; });
        html += `<hr><p><b>Totale: €${totale.toFixed(2)}</b></p>`;
        if (note) html += `<p><i>Note: ${escapeHtml(note)}</i></p>`;
        if (restoRichiesto > 0) html += `<p>Resto richiesto: €${restoRichiesto}</p>`;

        document.getElementById("popupRiepilogoContenuto").innerHTML = html;
        document.getElementById("popupRiepilogo").classList.remove("hidden");

        // 🔹 SE CONFERMA INVIO
        document.getElementById("confermaInvioPreordine").onclick = async () => {
            const now = new Date();
            const orario = now.toLocaleTimeString("it-IT", { hour: '2-digit', minute: '2-digit' });

            const preordine = {
                nome, orario, piatti, totale, note, haSoldiGiusti, restoRichiesto,
                timestamp: Date.now(),
                stato: piatti.length ? "da fare" : "completato",
                modalita: window.currentPreorderMode, // <-- SALVATAGGIO DELLA MODALITÀ!
                asporto: (window.currentPreorderMode === "deliveroo") // Deliveroo è SEMPRE asporto automatico
            };

            // Salva campi extra in base alla modalità
            if (window.currentPreorderMode === "deliveroo") {
                preordine.telefono = document.getElementById("telefonoCliente").value.trim();
                preordine.posizione = document.getElementById("posizioneCliente").value.trim();
                preordine.orarioConsegna = document.getElementById("orarioConsegnaCliente").value;
            } else if (window.currentPreorderMode === "sanmatteo") {
                preordine.telefono = document.getElementById("telefonoCliente").value.trim();
                preordine.posizione = document.getElementById("posizioneCliente").value.trim();
                preordine.orarioConsegna = document.getElementById("orarioConsegnaCliente").value;
            } else if (window.currentPreorderMode === "tavolo") {
                const urlP = new URLSearchParams(window.location.search);
                preordine.tavoloPreimpostato = urlP.get('t');
            }
            if (!preordine.telefono && window.settings.preordiniRichiediInfo === true && telValue) preordine.telefono = telValue; // BUG-61

            try {
                const nuovoPreordineRef = await preordiniRef.push(preordine);
                const preordineId = nuovoPreordineRef.key;

                mostraNotificaCentrale("✅ Preordine inviato!");
                
                // --- 4. LOGICA ANNULLAMENTO (30 SECONDI) ---
                document.getElementById("popupRiepilogo").classList.add("hidden");
                const btnInviaMain = document.getElementById("inviaPreordineBtn");
                const onclickOriginale = btnInviaMain.onclick; 
                let tempoResiduo = window.settings.tempoAnnullamento || 30;
                
                btnInviaMain.innerHTML = `⏳ Annulla Ordine (${tempoResiduo}s)`;
                btnInviaMain.style.background = "linear-gradient(135deg, #f44336, #d32f2f)"; 
                
                const timerAnnullamento = setInterval(() => {
                    tempoResiduo--;
                    if (tempoResiduo > 0) {
                        btnInviaMain.innerHTML = `⏳ Annulla Ordine (${tempoResiduo}s)`;
                    } else {
                        clearInterval(timerAnnullamento);
                        location.reload(); // Il tempo è scaduto, svuota tutto e ricarica
                    }
                }, 1000);

                btnInviaMain.onclick = async () => {
                    clearInterval(timerAnnullamento);
                    btnInviaMain.disabled = true;
                    btnInviaMain.innerText = "Annullamento...";
                    // BUG-06: prima l'errore veniva ignorato e un ordine già accettato risultava "annullato"
                    let annullabile = true;
                    try {
                        const snapAnn = await preordiniRef.child(preordineId).once("value");
                        if (!snapAnn.exists() || snapAnn.val().presoDa) annullabile = false;
                    } catch (e) { /* senza login le regole possono vietare la lettura: decide la cancellazione */ }
                    if (annullabile) {
                        try { await preordiniRef.child(preordineId).remove(); }
                        catch (err) { annullabile = false; }
                    }
                    if (!annullabile) {
                        mostraNotificaCentrale("⚠️ L'ordine è già stato preso in carico: non è più annullabile.");
                        setTimeout(() => location.reload(), 3000);
                        return;
                    }
                    mostraNotificaCentrale("🚫 Ordine annullato!");

                    btnInviaMain.innerHTML = "📩 Invia Preordine";
                    btnInviaMain.style.background = "linear-gradient(135deg, #4caf50, #2e7d32)"; 
                    btnInviaMain.disabled = false;
                    btnInviaMain.onclick = onclickOriginale;
                };

            } catch (err) {
                notifypreordini("❌ Errore nell'invio del preordine.", "critico");
                document.getElementById("popupRiepilogo").classList.add("hidden");
            }
        };

        document.getElementById("annullaInvioPreordine").onclick = () => document.getElementById("popupRiepilogo").classList.add("hidden");
    };
}
window.apriPopupPersonalizzaClienteModifica = function(idxCarrello) {
    const piattoCarrello = carrelloCliente[idxCarrello];
    const piattoMenu = menuItems[piattoCarrello.id];
    if (!piattoMenu) return;

    idPiattoInModifica = idxCarrello; // ⚠️ Qui salviamo l'INDICE NUMERICO del carrello
    tempVariantiCliente = JSON.parse(JSON.stringify(piattoCarrello.varianti || []));
    
    const popup = document.getElementById("popupPersonalizzaCliente");
    const maxGratis = piattoMenu.maxVariantiGratis || 0;
    const testoGratis = maxGratis > 0 ? `<br><small style="color:green; font-size:0.7em;">Hai ${maxGratis} aggiunte GRATIS su questo prodotto!</small>` : "";
    
    document.getElementById("titoloPersonalizza").innerHTML = `Modifica: ${piattoCarrello.nome} ${testoGratis}`;
    popup.style.display = "flex";

    renderVariantiCliente(piattoMenu, maxGratis);
};
// ================================================================
// ========== AUTO-DETECT DEL CONTESTO ============================
// ================================================================
document.addEventListener("DOMContentLoaded", () => {
    listenTemaRealtime(); // listener tema

    // 🔹 Controllo preordini abilitati per tab
    db.ref("impostazioni/preordiniAbilitati").once("value").then(snap => {
        const preordiniAbilitati = snap.val() === true; // BUG-58

        const preordiniTabBtnCassa = document.getElementById("preordiniTabBtn");
        const preordiniTabBtnAdmin = document.getElementById("preordiniTabBtnAdmin");

        if (!preordiniAbilitati) {
            if (preordiniTabBtnCassa) preordiniTabBtnCassa.style.display = "none";
            if (preordiniTabBtnAdmin) preordiniTabBtnAdmin.style.display = "none";
        }
    });

    if (document.getElementById("menuClienti")) {
        initPreordiniClienti();
    } else {
        initPreordiniInterni();
    }
});
document.addEventListener("change", ev => {
    const target = ev.target;
    if (!target.classList.contains("note-destinazione")) return;

    const dest = target.dataset.destinazione;
    const idOrdine = target.dataset.id;

    preordiniRef.child(idOrdine).once("value").then(snap => {
        if (!snap.exists()) return;
        const p = snap.val();
        let destinazioni = p.noteDestinazioni || [];

        if (target.checked) {
            if (!destinazioni.includes(dest)) destinazioni.push(dest);
        } else {
            destinazioni = destinazioni.filter(d => d !== dest);
        }

        preordiniRef.child(idOrdine).update({ noteDestinazioni: destinazioni });
    });
});

document.getElementById("preordiniTabBtn")?.addEventListener("click", () => {
    document.getElementById("preordiniTabBtn")?.classList.remove("tab-lampeggia");
});
function notifypreordini(msg, type = "info", playSoundFlag = false) {
    const msgLower = msg.toLowerCase();
    if (msgLower.includes("nuovo preordine") && window.aggiungiNotificaBadge) window.aggiungiNotificaBadge("preordini");
    const div = document.createElement("div");
    div.className = `toast preordineToast ${type}`;

    // Applica stile unificato tramite CSS invece di inline
    // Posizione e colori saranno gestiti dalle classi .toast.preordineToast.info/warn/error
    div.innerText = msg;
    document.body.appendChild(div);

    requestAnimationFrame(() => {
        div.style.opacity = "1";
    });

    // Scomparsa automatica
    setTimeout(() => {
        div.style.opacity = "0";
        setTimeout(() => div.remove(), 500);
    }, 4000);

    // Suono opzionale
    if (playSoundFlag && type === "info" && window.settings?.suonoCassa) {
        playSound("nuovo_preordine");
    }

    div.innerText = msg;
    document.body.appendChild(div);

    requestAnimationFrame(() => {
        div.style.opacity = "1";
    });

    // Scomparsa automatica
    setTimeout(() => {
        div.style.opacity = "0";
        setTimeout(() => div.remove(), 500);
    }, 4000);

    // Suono opzionale
    if (playSoundFlag && type === "info" && window.settings?.suonoCassa) {
        playSound("nuovo_preordine");
    }
}
function mostraNotificaCentrale(msg) {
    const box = document.getElementById("notificaCentrale");
    box.innerHTML = msg;
    box.classList.remove("hidden");

    requestAnimationFrame(() => {
        box.classList.add("show");
    });

    setTimeout(() => {
        box.classList.remove("show");
        setTimeout(() => box.classList.add("hidden"), 400);
    }, 1500);
}
// ===================== PLAY SOUND DINAMICO =====================
function playSound(nome) {
    if (!window.AudioContext) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();

    function playTone(frequency, duration, type = "sine", when = 0) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = type;
        osc.frequency.setValueAtTime(frequency, ctx.currentTime + when);
        gain.gain.setValueAtTime(0.1, ctx.currentTime + when);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(ctx.currentTime + when);
        osc.stop(ctx.currentTime + when + duration);
    }

    if (nome === "nuovo_preordine") {
        const toni = [
            { freq: 880, dur: 0.15, type: "sine" },
            { freq: 1046, dur: 0.15, type: "square" },
            { freq: 1318, dur: 0.2, type: "triangle" }
        ];

        toni.forEach((tono, i) => {
            playTone(tono.freq, tono.dur, tono.type, i * 0.2);
        });
    }
}
let tempVariantiCliente = [];
let idPiattoInModifica = null;

function apriPopupPersonalizzaCliente(id) {
    const piatto = menuItems[id];
    if (!piatto) return;

    idPiattoInModifica = id;
    tempVariantiCliente = [];
    
    const popup = document.getElementById("popupPersonalizzaCliente");
    const maxGratis = piatto.maxVariantiGratis || 0;
    const testoGratis = maxGratis > 0 ? `<br><small style="color:green; font-size:0.7em;">Hai ${maxGratis} aggiunte GRATIS su questo prodotto!</small>` : "";
    
    document.getElementById("titoloPersonalizza").innerHTML = `Personalizza: ${piatto.nome} ${testoGratis}`;
    popup.style.display = "flex";

    renderVariantiCliente(piatto, maxGratis);
}

function chiudiPopupPersonalizza() {
    document.getElementById("popupPersonalizzaCliente").style.display = "none";
}

function renderVariantiCliente(piatto, maxGratis) {
    const listaDiv = document.getElementById("listaIngredientiCliente");
    listaDiv.innerHTML = "";

    // Calcolo Intelligente del Prezzo Extra
    let totaleExtra = 0;
    const aggiunte = tempVariantiCliente.filter(v => v.tipo === "aggiunta");
    aggiunte.forEach((v, index) => {
        if (index >= maxGratis) totaleExtra += Number(v.prezzo || 0);
    });

    // --- NUOVO FIX: Leggiamo i contorni per mostrarli correttamente a schermo nel popup ---
    let costoContorniEsistenti = 0;
    if (typeof idPiattoInModifica === "number" && carrelloCliente[idPiattoInModifica] && carrelloCliente[idPiattoInModifica].contorniScelti) {
        carrelloCliente[idPiattoInModifica].contorniScelti.forEach(c => {
            costoContorniEsistenti += (c.prezzoPagato || 0) + (c.extraPrezzo || 0);
        });
    }

    const prezzoBaseScontato = calcolaPrezzoConScontoPerPiattoSingolo(piatto); 
    document.getElementById("totalePiattoPersonalizzato").innerText = (prezzoBaseScontato + totaleExtra + costoContorniEsistenti).toFixed(2);

    const aggiunteFatte = tempVariantiCliente.filter(v => v.tipo === "aggiunta").length;
    const isProssimaGratis = aggiunteFatte < maxGratis;
    const baseIds = (piatto.ingredienti || []).map(i => i.id);

    Object.entries(ingredientiGlobali).forEach(([ingId, ing]) => {
        const catsApp = ing.categorieApplicabili || [ing.categoria || "cibi"];
        const catPiatto = (piatto.categoria || "cibi").toLowerCase();
        
        const isBase = baseIds.includes(ingId);
        const isExtraFlag = (ing.usabileComeExtra === true) && catsApp.includes(catPiatto);

        let allowRemove = false;
        let allowAdd = false;

        if (window.settings.sistemaExtraAbilitato) {
            if (isBase) allowRemove = true;
            if (isExtraFlag) allowAdd = true;
        } else {
            if (isBase && isExtraFlag) allowRemove = true;
        }

        if (!allowRemove && !allowAdd) return;

        const row = document.createElement("div");
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.padding = "10px 0";
        row.style.borderBottom = "1px solid #eee";

        const nomeSpan = document.createElement("span");
        nomeSpan.innerText = ing.nome;
        const btnContainer = document.createElement("div");
        btnContainer.style.display = "flex";
        btnContainer.style.alignItems = "center";

        // RIMOZIONE 
        if (allowRemove) {
            const isRimosso = tempVariantiCliente.some(v => v.tipo === "rimozione" && v.id === ingId);
            const btnRemove = document.createElement("button");
            btnRemove.innerText = isRimosso ? "Annulla" : "- Togli";
            btnRemove.style.cssText = isRimosso ? "background:#ccc; padding:5px 10px; border-radius:5px;" : "background:#ff9800; color:white; padding:5px 10px; border-radius:5px; border:none;";
            btnRemove.onclick = () => {
                if (isRimosso) tempVariantiCliente = tempVariantiCliente.filter(v => !(v.tipo === "rimozione" && v.id === ingId));
                else tempVariantiCliente.push({ tipo: "rimozione", id: ingId, nome: ing.nome });
                renderVariantiCliente(piatto, maxGratis);
            };
            btnContainer.appendChild(btnRemove);
        }

        // AGGIUNTA MULTIPLA
        if (allowAdd) {
            const costoExtra = ing.prezzoExtra !== undefined ? Number(ing.prezzoExtra) : 0.50;
            const qtyExtra = ing.qtyExtra !== undefined ? Number(ing.qtyExtra) : 1;
            
            const occorrenze = tempVariantiCliente.filter(v => v.tipo === "aggiunta" && v.id === ingId).length;

            const wrapperAdd = document.createElement("div");
            wrapperAdd.style.display = "inline-flex";
            wrapperAdd.style.alignItems = "center";
            wrapperAdd.style.marginLeft = "5px";

            if (occorrenze > 0) {
                // Tasto Meno
                const btnMinus = document.createElement("button");
                btnMinus.innerText = "-";
                btnMinus.style.cssText = "background:#ccc; color:black; padding:4px 10px; border-radius:5px; border:none;";
                btnMinus.onclick = () => {
                    const reversedIndex = [...tempVariantiCliente].reverse().findIndex(v => v.tipo === "aggiunta" && v.id === ingId);
                    if (reversedIndex !== -1) {
                        const indexToRemove = tempVariantiCliente.length - 1 - reversedIndex;
                        tempVariantiCliente.splice(indexToRemove, 1);
                    }
                    renderVariantiCliente(piatto, maxGratis);
                };

                const spanCount = document.createElement("span");
                spanCount.innerText = occorrenze;
                spanCount.style.margin = "0 8px";
                spanCount.style.fontWeight = "bold";

                // Tasto Più
                const btnPlus = document.createElement("button");
                btnPlus.innerText = "+";
                btnPlus.style.cssText = "background:#4CAF50; color:white; padding:4px 10px; border-radius:5px; border:none;";
                btnPlus.onclick = () => {
                    tempVariantiCliente.push({ tipo: "aggiunta", id: ingId, nome: ing.nome, qty: qtyExtra, prezzo: costoExtra });
                    renderVariantiCliente(piatto, maxGratis);
                };

                wrapperAdd.appendChild(btnMinus);
                wrapperAdd.appendChild(spanCount);
                wrapperAdd.appendChild(btnPlus);
            } else {
                // Tasto Aggiungi iniziale
                const btnAdd = document.createElement("button");
                btnAdd.innerText = isProssimaGratis ? `+ Aggiungi (GRATIS)` : `+ Aggiungi (€${costoExtra.toFixed(2)})`;
                btnAdd.style.cssText = "background:#4CAF50; color:white; padding:5px 10px; border-radius:5px; border:none;";
                btnAdd.onclick = () => {
                    tempVariantiCliente.push({ tipo: "aggiunta", id: ingId, nome: ing.nome, qty: qtyExtra, prezzo: costoExtra });
                    renderVariantiCliente(piatto, maxGratis);
                };
                wrapperAdd.appendChild(btnAdd);
            }
            btnContainer.appendChild(wrapperAdd);
        }

        row.appendChild(nomeSpan);
        row.appendChild(btnContainer);
        listaDiv.appendChild(row);
    });

   document.getElementById("btnConfermaPersonalizzazione").onclick = () => {
        let extraFinali = 0;
        tempVariantiCliente.filter(v => v.tipo === "aggiunta").forEach((v, index) => {
            if (index >= maxGratis) extraFinali += Number(v.prezzo || 0);
        });

        if (typeof idPiattoInModifica === "number") {
            carrelloCliente[idPiattoInModifica].varianti = tempVariantiCliente;
            
            // SOMMIAMO I CONTORNI ALL'EXTRA
            let costoContorni = 0;
            if (carrelloCliente[idPiattoInModifica].contorniScelti) {
                carrelloCliente[idPiattoInModifica].contorniScelti.forEach(c => {
                    costoContorni += (c.prezzoPagato || 0) + (c.extraPrezzo || 0);
                });
            }
            carrelloCliente[idPiattoInModifica].extraPrezzo = extraFinali + costoContorni;
        } else {
            // AGGIUNTA COME PIATTO NUOVO
            carrelloCliente.push({
                id: idPiattoInModifica,
                nome: piatto.nome,
                prezzo: piatto.prezzo, 
                sconto: piatto.sconto || null,
                categoria: piatto.categoria,
                ingredienti: piatto.ingredienti ? JSON.parse(JSON.stringify(piatto.ingredienti)) : [],
                varianti: tempVariantiCliente,
                contorniScelti: [],
                extraPrezzo: extraFinali,
                quantita: 1,
                maxVariantiGratis: piatto.maxVariantiGratis || 0
            });
        }
        
        chiudiPopupPersonalizza();
        aggiornaRiepilogoCarrelloUI();  
    };
}
// Calcola lo sconto per la singola unità
function calcolaPrezzoConScontoPerPiattoSingolo(piatto) {
    if (!piatto) return 0;
    // Cerca il prezzo in vari campi possibili a seconda se è Piatto o Contorno
    let p = Number(piatto.prezzo !== undefined ? piatto.prezzo : (piatto.prezzoOriginale !== undefined ? piatto.prezzoOriginale : 0));
    if (piatto.sconto && piatto.sconto.tipo === "percentuale") {
        p = p * (1 - (Number(piatto.sconto.valore) || 0) / 100);
    }
    return p;
}
// ==========================================
// FUNZIONI DEL CARRELLO VISIVO (CLIENTE)
// ==========================================

function calcolaPrezzoConScontoPerPiatto(piatto, comandaIntera) {
    const q = piatto.quantita || 1;
    
    // Niente più somme dinamiche dei contorni qui, l'extraPrezzo gestisce già tutto in armonia!
    const prezzoRigaSenzaSconto = (piatto.prezzo || 0) + (piatto.extraPrezzo || 0);

    if(!piatto.sconto) return prezzoRigaSenzaSconto * q;

    if(piatto.sconto.tipo === "percentuale"){
        const scontoNetto = (piatto.prezzo || 0) * ((Number(piatto.sconto.valore)||0)/100);
        return (prezzoRigaSenzaSconto - scontoNetto) * q;
    } 

    if(piatto.sconto.tipo === "x_paga_y" || piatto.sconto.tipo === "x_paga_y_fisso"){
        let qTotale = comandaIntera.filter(p => p.id === piatto.id).length;
        const x = parseInt(piatto.sconto.valore.x);

        if (qTotale < x) return prezzoRigaSenzaSconto * q;

        const numGruppi = Math.floor(qTotale / x);
        const resto = qTotale % x;

        let costoScontatoIntero = 0;
        if (piatto.sconto.tipo === "x_paga_y") {
            const y = parseInt(piatto.sconto.valore.y);
            costoScontatoIntero = (numGruppi * y * piatto.prezzo) + (resto * piatto.prezzo);
        } else { 
            const y = parseFloat(piatto.sconto.valore.y);
            costoScontatoIntero = (numGruppi * y) + (resto * piatto.prezzo);
        }

        const costoTotaleBase = qTotale * piatto.prezzo;
        const scontoTotale = costoTotaleBase - costoScontatoIntero;

        return (prezzoRigaSenzaSconto * q) - ((q / qTotale) * scontoTotale);
    }
    return prezzoRigaSenzaSconto * q;
}

function aggiornaRiepilogoCarrelloUI() {
    let nuovoTotale = 0;
    let totaleGrezzo = 0;
    const listaCarrello = document.getElementById("listaCarrello");
    const carrelloContainer = document.getElementById("carrelloContainer");

    if (listaCarrello) listaCarrello.innerHTML = "";
    if (carrelloContainer) carrelloContainer.style.display = carrelloCliente.length === 0 ? "none" : "block";

    if (listaCarrello && carrelloCliente.length > 0 && window.settings.sistemaExtraAbilitato) {
         listaCarrello.innerHTML = "<div style='font-size:0.85em; color:#777; font-style:italic; margin-bottom:5px; text-align:center;'>Clicca sul nome di un piatto o di un contorno per aggiungere o togliere ingredienti.</div>";
    }

    carrelloCliente.forEach((item, index) => {
        // FIX TOTALI: Usiamo direttamente extraPrezzo senza ricalcolare al volo i contorni
        const costoRigaGrezzo = (item.prezzo || 0) + (item.extraPrezzo || 0);
        const costoRigaScontato = calcolaPrezzoConScontoPerPiatto(item, carrelloCliente);
        
        totaleGrezzo += costoRigaGrezzo;
        nuovoTotale += costoRigaScontato;

        if (listaCarrello) {
            const divRiga = document.createElement("div");
            divRiga.style.padding = "10px 0"; divRiga.style.borderBottom = "1px dashed #eee";
            divRiga.style.display = "flex"; divRiga.style.justifyContent = "space-between";
            divRiga.style.alignItems = "center"; divRiga.style.gap = "15px";

            let htmlVarianti = "";
            if (item.varianti && item.varianti.length > 0) {
                let conteggio = {};
                item.varianti.forEach(v => {
                    let key = v.tipo + "_" + v.nome;
                    if (!conteggio[key]) conteggio[key] = { tipo: v.tipo, nome: v.nome, count: 0 };
                    conteggio[key].count++;
                });
                const variantiTxt = Object.values(conteggio).map(v => {
                    let qTxt = v.count > 1 ? `${v.count}x ` : "";
                    return v.tipo === "aggiunta" ? `<span style="color:green;">+ ${qTxt}${v.nome}</span>` : `<span style="color:red;">- Senza ${v.nome}</span>`;
                }).join("<br>");
                htmlVarianti = `<div style="font-size: 0.8em; color: #777; margin-top: 4px;">${variantiTxt}</div>`;
            }
            
            let htmlCombo = "";
            if (item.contorniScelti && item.contorniScelti.length > 0) {
                const cTxt = item.contorniScelti.map((c, cIdx) => {
                    let varsTxt = c.varianti && c.varianti.length > 0 ? " <small style='color:#777;'>(" + c.varianti.map(v => v.tipo==='aggiunta'?`+${v.nome}`:`-${v.nome}`).join(", ") + ")</small>" : "";
                    
                    const clickStr = window.settings.sistemaExtraAbilitato ? `onclick="apriPopupVariantiContornoCliente(${index}, ${cIdx})"` : "";
                    const curStr = window.settings.sistemaExtraAbilitato ? "cursor:pointer; text-decoration:underline;" : "cursor:default;";

                    // 🔥 Mostra esplicitamente se ci sono extra a pagamento sul contorno
                    const extraCostoStr = ((c.prezzoPagato || 0) + (c.extraPrezzo || 0)) > 0 ? ` (+€${((c.prezzoPagato || 0) + (c.extraPrezzo || 0)).toFixed(2)})` : "";

                    return c.isGratis && extraCostoStr === ""
                        ? `<span style="color:#2e7d32; font-weight:bold; ${curStr}" ${clickStr}>↳ ${c.nome}${varsTxt}</span>` 
                        : `<span style="color:#555; ${curStr}" ${clickStr}>↳ ${c.nome}${extraCostoStr}${varsTxt}</span>`;
                }).join("<br>");
                htmlCombo = `<div style="font-size: 0.85em; margin-top: 4px;">${cTxt}</div>`;
            }

            const onclickStr = window.settings.sistemaExtraAbilitato ? `onclick="apriPopupPersonalizzaClienteModifica(${index})"` : "";
            const cursorStr = window.settings.sistemaExtraAbilitato ? "cursor: pointer; text-decoration: underline;" : "cursor: default;";

            divRiga.innerHTML = `
                <div style="flex: 1 1 auto; text-align: left; padding-right: 15px; word-break: break-word;">
                    <b ${onclickStr} style="color: #333; font-size: 1.1em; ${cursorStr}" title="${window.settings.sistemaExtraAbilitato ? 'Clicca per personalizzare' : ''}">${item.nome}</b>
                    ${htmlVarianti}
                    ${htmlCombo}
                </div>
                <div style="flex: 0 0 auto; font-weight: bold; font-size: 1.1em; color: #4CAF50; white-space: nowrap; margin-right: 15px;">
                    €${costoRigaGrezzo.toFixed(2)}
                </div>
                <button onclick="rimuoviDalCarrello(${index})" style="flex: 0 0 auto; background: #fff; color: #ff5252; border: 1px solid #ff5252; border-radius: 8px; padding: 6px 12px; cursor: pointer; font-size: 0.9em; font-weight: bold; transition: 0.2s; white-space: nowrap;">Rimuovi</button>
            `;
            listaCarrello.appendChild(divRiga);
        }
    });

    totale = Number(nuovoTotale.toFixed(2));
    
    // Mostriamo il risparmio se c'è
    const risparmio = totaleGrezzo - totale;
    if (risparmio > 0.01 && listaCarrello) {
        const divSconto = document.createElement("div");
        divSconto.style.padding = "10px 0"; divSconto.style.color = "#d32f2f";
        divSconto.style.fontWeight = "bold"; divSconto.style.textAlign = "right";
        divSconto.innerHTML = `Sconto Applicato (Offerte): -€${risparmio.toFixed(2)}`;
        listaCarrello.appendChild(divSconto);
    }

    const totaleSpan = document.getElementById("totaleCliente");
    if (totaleSpan) totaleSpan.innerText = totale.toFixed(2);
    
    if (typeof menuItems !== 'undefined') {
        Object.keys(menuItems).forEach(id => {
            const btn = document.getElementById(`btn-add-${id}`);
            if (btn && !btn.disabled && !btn.innerText.includes("Esaurito")) { 
                const count = carrelloCliente.filter(item => item.id === id).length;
                if (count > 0) { btn.innerHTML = `✅ Aggiunto (${count})`; btn.style.background = "#e8f5e9"; } 
                else { btn.innerHTML = `+ Aggiungi`; btn.style.background = "transparent"; }
            }
        });
    }
}

window.apriPopupVariantiContornoCliente = function(idxCarrello, idxContorno) {
    const piattoPadre = carrelloCliente[idxCarrello];
    const contorno = piattoPadre.contorniScelti[idxContorno];
    const piattoOriginale = menuItems[contorno.id];
    if (!piattoOriginale) return;

    if (!contorno.varianti) contorno.varianti = [];
    let tempVariantiCliente = JSON.parse(JSON.stringify(contorno.varianti));

    const popup = document.getElementById("popupPersonalizzaCliente");
    const maxGratis = piattoOriginale.maxVariantiGratis || 0;
    const testoGratis = maxGratis > 0 ? `<br><small style="color:green; font-size:0.7em;">Hai ${maxGratis} aggiunte GRATIS su questo prodotto!</small>` : "";
    document.getElementById("titoloPersonalizza").innerHTML = `Personalizza: ${contorno.nome} ${testoGratis}`;
    popup.style.display = "flex";

    function renderVariantiContorno() {
        const listaDiv = document.getElementById("listaIngredientiCliente");
        listaDiv.innerHTML = "";
        let totaleExtra = 0;
        tempVariantiCliente.filter(v => v.tipo === "aggiunta").forEach((v, index) => {
            if (index >= maxGratis) totaleExtra += Number(v.prezzo || 0);
        });

        document.getElementById("totalePiattoPersonalizzato").innerText = (piattoOriginale.prezzo + totaleExtra).toFixed(2);
        const aggiunteFatte = tempVariantiCliente.filter(v => v.tipo === "aggiunta").length;
        const isProssimaGratis = aggiunteFatte < maxGratis;

        const baseIds = (piattoOriginale.ingredienti || []).map(i => i.id).filter(id => id);
        const baseNomi = (piattoOriginale.ingredienti || []).map(i => (i.nome || "").trim().toLowerCase());

        Object.entries(ingredientiGlobali || {}).forEach(([ingId, ing]) => {
            const catsApp = ing.categorieApplicabili || [ing.categoria || "cibi"];
            let catPiatto = (piattoOriginale.categoria || "cibi").toLowerCase();
            if (catPiatto === "cucina") catPiatto = "cibi";

            const isBase = baseIds.includes(ingId) || baseNomi.includes((ing.nome || "").trim().toLowerCase());
            const isExtraFlag = (ing.usabileComeExtra === true) && catsApp.includes(catPiatto);

            let allowRemove = false;
            let allowAdd = false;

            if (window.settings.sistemaExtraAbilitato) {
                if (isBase) allowRemove = true;
                if (isExtraFlag) allowAdd = true;
            } else {
                if (isBase && isExtraFlag) allowRemove = true;
            }

            if (!allowRemove && !allowAdd) return;

            const row = document.createElement("div");
            row.className = "ingrediente-row-cliente";
            row.style.cssText = "display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid #eee;";
            
            const nomeSpan = document.createElement("span");
            nomeSpan.innerText = ing.nome;
            nomeSpan.style.fontWeight = "bold";

            const btnContainer = document.createElement("div");
            btnContainer.style.display = "flex"; btnContainer.style.alignItems = "center";

            if (allowRemove) {
                const isRimosso = tempVariantiCliente.some(v => v.tipo === "rimozione" && v.id === ingId);
                const btnRemove = document.createElement("button");
                btnRemove.innerText = isRimosso ? "Annulla" : "- Togli";
                btnRemove.style.cssText = isRimosso ? "background:#ccc; padding:5px 10px; border-radius:5px;" : "background:#ff9800; color:white; padding:5px 10px; border-radius:5px; border:none;";
                btnRemove.onclick = () => {
                    if (isRimosso) tempVariantiCliente = tempVariantiCliente.filter(v => !(v.tipo === "rimozione" && v.id === ingId));
                    else tempVariantiCliente.push({ tipo: "rimozione", id: ingId, nome: ing.nome });
                    // 🔥 FIX: Chiama la funzione corretta senza parametri!
                    renderVariantiContorno();
                };
                btnContainer.appendChild(btnRemove);
            }

            if (allowAdd) {
                const costoExtra = ing.prezzoExtra !== undefined ? Number(ing.prezzoExtra) : 0.50;
                const occorrenze = tempVariantiCliente.filter(v => v.tipo === "aggiunta" && v.id === ingId).length;
                const wrapperAdd = document.createElement("div"); wrapperAdd.style.cssText = "display:inline-flex; align-items:center; margin-left:5px;";

                if (occorrenze > 0) {
                    const btnMinus = document.createElement("button"); btnMinus.innerText = "-"; btnMinus.style.cssText = "background:#ccc; padding:4px 10px; border-radius:5px; border:none;";
                    btnMinus.onclick = () => {
                        const rIndex = [...tempVariantiCliente].reverse().findIndex(v => v.tipo === "aggiunta" && v.id === ingId);
                        if (rIndex !== -1) tempVariantiCliente.splice(tempVariantiCliente.length - 1 - rIndex, 1);
                        // 🔥 FIX: Chiama la funzione corretta senza parametri!
                        renderVariantiContorno();
                    };
                    const spanCount = document.createElement("span"); spanCount.innerText = occorrenze; spanCount.style.cssText = "margin:0 8px; font-weight:bold;";
                    const btnPlus = document.createElement("button"); btnPlus.innerText = "+"; btnPlus.style.cssText = "background:#4CAF50; color:white; padding:4px 10px; border-radius:5px; border:none;";
                    btnPlus.onclick = () => { tempVariantiCliente.push({ tipo: "aggiunta", id: ingId, nome: ing.nome, qty: 1, prezzo: costoExtra }); renderVariantiContorno(); }; // 🔥 FIX

                    wrapperAdd.appendChild(btnMinus); wrapperAdd.appendChild(spanCount); wrapperAdd.appendChild(btnPlus);
                } else {
                    const btnAdd = document.createElement("button");
                    btnAdd.innerText = isProssimaGratis ? `+ Gratis` : `+ €${costoExtra.toFixed(2)}`;
                    btnAdd.style.cssText = "background:#4CAF50; color:white; padding:5px 10px; border-radius:5px; border:none;";
                    btnAdd.onclick = () => { tempVariantiCliente.push({ tipo: "aggiunta", id: ingId, nome: ing.nome, qty: 1, prezzo: costoExtra }); renderVariantiContorno(); }; // 🔥 FIX
                    wrapperAdd.appendChild(btnAdd);
                }
                btnContainer.appendChild(wrapperAdd);
            }
            row.appendChild(nomeSpan); row.appendChild(btnContainer); listaDiv.appendChild(row);
        });
    }

    renderVariantiContorno();

    // 🔥 FIX: Salva l'extra SOLO nel contorno!
    const btnSalva = document.getElementById("btnConfermaPersonalizzazione");
    if(btnSalva) {
        btnSalva.onclick = () => {
            contorno.varianti = tempVariantiCliente;
            let ext = 0;
            tempVariantiCliente.filter(v => v.tipo === "aggiunta").forEach((v, idx) => { 
                if (idx >= maxGratis) ext += Number(v.prezzo || 0); 
            });
            contorno.extraPrezzo = ext; 

            // RICOLCOLA L'EXTRA DEL PIATTO PADRE (Esattamente come fa la Cassa)
            let nuovoExtraMain = 0;
            if (piattoPadre.varianti) {
                piattoPadre.varianti.filter(v => v.tipo === "aggiunta").forEach((v, idx) => {
                    if (idx >= (piattoPadre.maxVariantiGratis || 0)) nuovoExtraMain += Number(v.prezzo || 0);
                });
            }
            if (piattoPadre.contorniScelti) {
                piattoPadre.contorniScelti.forEach(c => {
                    nuovoExtraMain += (c.prezzoPagato || 0) + (c.extraPrezzo || 0);
                });
            }
            piattoPadre.extraPrezzo = nuovoExtraMain;

            chiudiPopupPersonalizza();
            aggiornaRiepilogoCarrelloUI();
        };
    }

    const btnAnnulla = document.getElementById("btnAnnullaPersonalizzazione");
    if(btnAnnulla) {
        btnAnnulla.onclick = () => { chiudiPopupPersonalizza(); };
    }
} // <-- fine funzione apriPopupVariantiContornoCliente
document.addEventListener('DOMContentLoaded', () => {
    const standDisplay = document.getElementById('nome-stand-display');

    firebase.database().ref('impostazioni/nomeStand').once('value')
        .then((snapshot) => {
            const nomeStand = snapshot.val();
            if (nomeStand && standDisplay) {
                standDisplay.textContent = nomeStand;
            }
        })
        .catch((error) => {
            console.error("Errore nel recupero del nome stand:", error);
        });
});
// Permette al cliente di cancellare un piatto se ci ha ripensato
function rimuoviDalCarrello(index) {
    carrelloCliente.splice(index, 1);
    aggiornaRiepilogoCarrelloUI();
}    

// ==========================================
// FUNZIONI COMBO / CONTORNI (CLIENTE)
// ==========================================

// 1. Apre il modale per la scelta dei contorni
window.apriPopupComboCliente = function(idCombo) {
    const piattoCombo = menuItems[idCombo];
    if (!piattoCombo) return;

    // Trova tutti i contorni disponibili e non bloccati
    const tuttiIContorni = Object.entries(menuItems)
        .filter(([id, item]) => item.isContorno === true && !item.bloccato)
        .map(([id, item]) => ({ id, ...item }));

    if (tuttiIContorni.length === 0) {
        // Fallback: se non ci sono contorni a menu, passa direttamente agli extra o aggiunge
        if (window.settings.sistemaExtraAbilitato) {
            apriPopupPersonalizzaCliente(idCombo);
        } else {
            aggiungiVeloceCarrello(idCombo);
        }
        return;
    }

    const numScelte = piattoCombo.numContorniScelta || 1;
    let contorniSelezionati = [];

    // Crea dinamicamente il popup HTML se non esiste
    let popup = document.getElementById("popupComboClienteDinamico");
    if (!popup) {
        popup = document.createElement("div");
        popup.id = "popupComboClienteDinamico";
        popup.style.cssText = "display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.6); z-index:10000; justify-content:center; align-items:center;";
        popup.innerHTML = `
            <div style="background:#fff; width:90%; max-width:400px; border-radius:12px; padding:20px; box-shadow:0 5px 15px rgba(0,0,0,0.3); display:flex; flex-direction:column; max-height:90vh;">
                <h3 id="titoloComboDinamico" style="margin-top:0; color:#333; font-size:1.2em; text-align:center;"></h3>
                <p style="text-align:center; color:#666; font-size:0.9em; margin-bottom:15px;" id="sottotitoloComboDinamico"></p>
                
                <div id="listaContorniDinamico" style="flex:1; overflow-y:auto; margin-bottom:15px; border-top:1px solid #eee; border-bottom:1px solid #eee; padding:10px 0;"></div>
                
                <div style="display:flex; justify-content:space-between; gap:10px; margin-top:10px;">
                    <button id="btnAnnullaComboDinamico" style="flex:1; padding:10px; border:none; border-radius:8px; background:#ccc; color:#333; font-weight:bold; cursor:pointer;">Annulla</button>
                    <button id="btnConfermaComboDinamico" style="flex:1; padding:10px; border:none; border-radius:8px; background:#4CAF50; color:white; font-weight:bold; cursor:pointer;" disabled>Conferma</button>
                </div>
            </div>
        `;
        document.body.appendChild(popup);
    }

    document.getElementById("titoloComboDinamico").innerText = `Componi: ${piattoCombo.nome}`;
    document.getElementById("sottotitoloComboDinamico").innerText = `Scegli ${numScelte} contorn${numScelte > 1 ? 'i' : 'o'}`;
    
    const listaDiv = document.getElementById("listaContorniDinamico");
    listaDiv.innerHTML = "";
    
    const btnConferma = document.getElementById("btnConfermaComboDinamico");
    btnConferma.disabled = true;

    function aggiornaUI() {
        btnConferma.disabled = contorniSelezionati.length !== numScelte;
        document.querySelectorAll(".combo-checkbox").forEach(chk => {
            const idContorno = chk.dataset.id;
            chk.checked = contorniSelezionati.some(c => c.id === idContorno);
            chk.disabled = (contorniSelezionati.length >= numScelte && !chk.checked);
        });
    }

    tuttiIContorni.forEach(contorno => {
        const row = document.createElement("div");
        row.style.cssText = "display:flex; justify-content:space-between; align-items:center; padding:10px; border-bottom:1px solid #f5f5f5; cursor:pointer;";
        
        const lbl = document.createElement("label");
        lbl.style.cssText = "display:flex; align-items:center; gap:10px; width:100%; cursor:pointer; margin:0;";
        
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.className = "combo-checkbox";
        chk.dataset.id = contorno.id;
        chk.style.transform = "scale(1.2)";
        
        chk.onchange = (e) => {
            if (e.target.checked) {
                if (contorniSelezionati.length < numScelte) {
                    contorniSelezionati.push({
                        id: contorno.id,
                        nome: contorno.nome,
                        prezzoOriginale: contorno.prezzo || 0,
                        prezzoPagato: 0, // Nelle combo i contorni base sono inclusi nel prezzo (Gratis)
                        extraPrezzo: 0,
                        isGratis: true,
                        varianti: []
                    });
                }
            } else {
                contorniSelezionati = contorniSelezionati.filter(c => c.id !== contorno.id);
            }
            aggiornaUI();
        };
        
        const testoSp = document.createElement("span");
        testoSp.innerText = contorno.nome;
        testoSp.style.fontSize = "1.1em";
        
        lbl.appendChild(chk);
        lbl.appendChild(testoSp);
        row.appendChild(lbl);
        listaDiv.appendChild(row);
    });

    // Mostra il modale
    popup.style.display = "flex";

    document.getElementById("btnAnnullaComboDinamico").onclick = () => {
        popup.style.display = "none";
    };

    document.getElementById("btnConfermaComboDinamico").onclick = () => {
        aggiungiComboCarrelloCliente(piattoCombo, idCombo, contorniSelezionati, 0);
        popup.style.display = "none";
        if(typeof mostraNotificaCentrale === "function") mostraNotificaCentrale("✅ Aggiunto al carrello!");
    };
};

// 2. Salva il piatto e i contorni nel carrello (riscritto per includere correttamente gli sconti)
window.aggiungiComboCarrelloCliente = function(piattoCombo, idCombo, contorniDaSalvare, extraComboCalcolato) {
    // FIX: Calcoliamo subito il prezzo scontato come facciamo nell'aggiunta rapida
    // BUG-125: nel carrello va il prezzo PURO del menu (come nell'aggiunta rapida): lo sconto lo applica
    // calcolaPrezzoConScontoPerPiatto leggendo "sconto". Prima il prezzo era già scontato e lo sconto veniva applicato due volte.
    const prezzoBaseScontato = Number(piattoCombo.prezzo) || 0; 

    carrelloCliente.push({
        id: idCombo,
        nome: piattoCombo.nome,
        prezzo: prezzoBaseScontato, 
        categoria: piattoCombo.categoria,
        ingredienti: piattoCombo.ingredienti ? JSON.parse(JSON.stringify(piattoCombo.ingredienti)) : [],
        varianti: [], // Le varianti all'Hamburger si aggiungeranno cliccando dal carrello
        extraPrezzo: extraComboCalcolato, 
        quantita: 1,
        contorniScelti: contorniDaSalvare,
        sconto: piattoCombo.sconto || null,
        tags: piattoCombo.tags || {}
    });
    
    if (typeof aggiornaRiepilogoCarrelloUI === "function") aggiornaRiepilogoCarrelloUI();
};
// ================= GESTIONE PIATTI COMBO CLIENTI =================
let statoComboCliente = { piattoId: null, contorniSelezionati: [] };

window.chiudiPopupCombo = function() {
    const p = document.getElementById("popupCombo");
    if(p) p.style.display = "none";
};

// Questa è la funzione corretta cercata dal click del bottone "Aggiungi"
window.apriPopupComboCliente = function(id) {
    const piatto = menuItems[id];
    if (!piatto) return;

    statoComboCliente = { piattoId: id, contorniSelezionati: [] };
    const titoloEl = document.getElementById("titoloCombo");
    if(titoloEl) titoloEl.innerText = `Scegli i contorni per: ${piatto.nome}`;
    
    const popupEl = document.getElementById("popupCombo");
    if(popupEl) popupEl.style.display = "flex";

    renderListaPiattiComboCliente(piatto);
};

function renderListaPiattiComboCliente(piattoCombo) {
    const listaDiv = document.getElementById("listaPiattiCombo");
    if (!listaDiv) return;
    listaDiv.innerHTML = "";
    
    const maxGratis = piattoCombo.maxContorniGratis || 0;
    const arrayIDValidi = piattoCombo.piattiComboAmmessi || []; 

    const infoGratisEl = document.getElementById("infoComboGratis");
    if(infoGratisEl) {
        infoGratisEl.innerText = maxGratis > 0 
            ? `Hai diritto a ${maxGratis} contorn${maxGratis > 1 ? 'i' : 'o'} GRATIS!` 
            : `Nessun contorno gratis incluso, verranno calcolati a prezzo di listino.`;
    }

    let piattiAmmessi = [];
    Object.entries(menuItems || {}).forEach(([pId, p]) => {
        if (arrayIDValidi.includes(pId) && !p.bloccato) {
            piattiAmmessi.push({ id: pId, ...p });
        }
    });

    if (piattiAmmessi.length === 0) {
        listaDiv.innerHTML = "<p>Nessun contorno disponibile al momento.</p>";
    }

    // Calcolo intelligente dei prezzi extra dei contorni oltre la soglia gratuita
    let contorniPagamento = statoComboCliente.contorniSelezionati.slice(maxGratis);
    let gruppiPagamento = {};
    contorniPagamento.forEach(c => {
        const key = c.id || c.nome;
        if (!gruppiPagamento[key]) gruppiPagamento[key] = { ...c, count: 0 };
        gruppiPagamento[key].count++;
    });

    let totaleExtra = 0;
    Object.values(gruppiPagamento).forEach(g => {
        const pOriginale = menuItems[g.id] || {};
        let costoGruppo = g.prezzoBase * g.count; 

        if (pOriginale.sconto) {
            const sc = pOriginale.sconto;
            if (sc.tipo === "percentuale") {
                costoGruppo -= (costoGruppo * (sc.valore / 100));
            } else if (sc.tipo === "x_paga_y") {
                const x = parseInt(sc.valore.x);
                const y = parseInt(sc.valore.y);
                costoGruppo = (Math.floor(g.count / x) * y + (g.count % x)) * g.prezzoBase;
            } else if (sc.tipo === "x_paga_y_fisso") {
                const x = parseInt(sc.valore.x);
                const y = parseFloat(sc.valore.y);
                costoGruppo = (Math.floor(g.count / x) * y) + (g.count % x) * g.prezzoBase;
            }
        }
        totaleExtra += Math.max(0, costoGruppo);
        g.costoUnitario = Math.max(0, costoGruppo) / g.count; // prezzo scontato di ogni contorno del gruppo (serve a prezzoPagato)
    });

    const extraEl = document.getElementById("totaleExtraCombo");
    if(extraEl) extraEl.innerText = totaleExtra.toFixed(2);

    const quantitaTotaleScelta = statoComboCliente.contorniSelezionati.length;

    piattiAmmessi.forEach(pAmmesso => {
        const occorrenze = statoComboCliente.contorniSelezionati.filter(c => c.id === pAmmesso.id).length;
        
        let prezzoDaMostrare = pAmmesso.prezzo;
        if (pAmmesso.sconto && pAmmesso.sconto.tipo === "percentuale") {
            prezzoDaMostrare -= (prezzoDaMostrare * (pAmmesso.sconto.valore / 100));
        }
        prezzoDaMostrare = Math.max(0, prezzoDaMostrare);
        
        const btnPrezzoTxt = (quantitaTotaleScelta < maxGratis) ? "GRATIS" : `+€${prezzoDaMostrare.toFixed(2)}`;

        const row = document.createElement("div");
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.padding = "8px 0";
        row.style.borderBottom = "1px solid #eee";

        row.innerHTML = `
            <div style="flex:1; text-align: left;"><b>${pAmmesso.nome}</b> <small style="color:#777;">(€${pAmmesso.prezzo.toFixed(2)})</small></div>
            <div style="display:flex; align-items:center; gap:8px;">
                ${occorrenze > 0 ? `
                    <button onclick="rimuoviContornoComboCliente('${pAmmesso.id}')" style="background:#ccc; border:none; padding:5px 12px; border-radius:6px; font-weight:bold; cursor:pointer;">-</button>
                    <span style="font-weight:bold;">${occorrenze}</span>
                ` : ''}
                <button onclick="aggiungiContornoComboCliente('${pAmmesso.id}')" style="background:#4CAF50; color:white; border:none; padding:5px 10px; border-radius:6px; font-weight:bold; cursor:pointer;">${occorrenze > 0 ? '+' : btnPrezzoTxt}</button>
            </div>
        `;
        listaDiv.appendChild(row);
    });

    const btnConferma = document.getElementById("btnConfermaCombo");
    if(btnConferma) {
        btnConferma.onclick = () => {
            chiudiPopupCombo();
            let contorniDaSalvare = [];
            statoComboCliente.contorniSelezionati.forEach((c, index) => {
                contorniDaSalvare.push({
                    id: c.id, 
                    nome: c.nome,
                    prezzoOriginale: c.prezzoBase,
                    prezzoPagato: (index >= maxGratis) ? ((gruppiPagamento[c.id || c.nome] && gruppiPagamento[c.id || c.nome].costoUnitario !== undefined) ? gruppiPagamento[c.id || c.nome].costoUnitario : c.prezzoBase) : 0, 
                    isGratis: (index < maxGratis),
                    categoria: menuItems[c.id]?.categoria || "cibi",
                    tags: c.tags || {}
                });
            });

            // BUG-125: nel carrello va il prezzo PURO del menu (come nell'aggiunta rapida): lo sconto lo applica
    // calcolaPrezzoConScontoPerPiatto leggendo "sconto". Prima il prezzo era già scontato e lo sconto veniva applicato due volte.
    const prezzoBaseScontato = Number(piattoCombo.prezzo) || 0; 

            // Inseriamo il piatto combo configurato nel carrello dei preordini
            carrelloCliente.push({
                id: piattoCombo.id || statoComboCliente.piattoId,
                nome: piattoCombo.nome, 
                prezzo: prezzoBaseScontato, 
                categoria: piattoCombo.categoria,
                ingredienti: piattoCombo.ingredienti ? JSON.parse(JSON.stringify(piattoCombo.ingredienti)) : [],
                varianti: [], 
                extraPrezzo: totaleExtra, 
                quantita: 1, 
                maxVariantiGratis: piattoCombo.maxVariantiGratis || 0,
                contorniScelti: contorniDaSalvare,
                sconto: piattoCombo.sconto || null 
            });
            
            if (typeof aggiornaRiepilogoCarrelloUI === "function") {
                aggiornaRiepilogoCarrelloUI();
            }
        };
    }
}

window.aggiungiContornoComboCliente = function(idPiattino) {
    const p = menuItems[idPiattino];
    if (!p) return;
    statoComboCliente.contorniSelezionati.push({ 
        id: idPiattino, 
        nome: p.nome, 
        prezzoBase: p.prezzo 
    });
    renderListaPiattiComboCliente(menuItems[statoComboCliente.piattoId]);
};

window.rimuoviContornoComboCliente = function(idPiattino) {
    const arr = statoComboCliente.contorniSelezionati;
    const index = arr.map(e => e.id).lastIndexOf(idPiattino);
    if (index > -1) arr.splice(index, 1);
    renderListaPiattiComboCliente(menuItems[statoComboCliente.piattoId]);
};
// Apre il popup dei conti separati leggendo i dati dal preordine
window.apriPopupContiSeparatiPerPreordine = async function(id) {
    // Usiamo ultimiPreordini (cache di Cassa) o scarichiamo dal DB
    const p = ultimiPreordini[id] || (await db.ref("preordini/" + id).once("value")).val();
    if (!p) return;
    
    let totale = 0;
    const piattiPerCalcolo = p.piatti || [];
    piattiPerCalcolo.forEach(pi => {
        if (typeof calcolaPrezzoConSconto === "function") {
            totale += calcolaPrezzoConSconto(pi);
        } else {
            totale += (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)) * (pi.quantita || 1);
        }
    });
    
    document.getElementById("contoMistoTotaleDovuto").innerText = "€" + totale.toFixed(2);
    
    // Passiamo le variabili per far capire al popup che siamo in un preordine
    window.idPreordineInDivisione = id;
    window.comandaInDivisione = piattiPerCalcolo;
    
    document.getElementById("mistoInputContanti").value = "";
    document.getElementById("mistoInputPos").value = totale.toFixed(2);
    document.getElementById("erroreContiMisti").innerText = "";
    
    document.getElementById("romanaInputPersone").value = 2;
    if (typeof calcolaAllaRomana === "function") calcolaAllaRomana(); 
    
    if (typeof generaListaArticoliDaDividere === "function") generaListaArticoliDaDividere(); 
    window.totaleAssegnatoArticoli = { contanti: 0, pos: 0 };
    if(document.getElementById("riepilogoArticoliPagati")) document.getElementById("riepilogoArticoliPagati").innerText = "";

    document.getElementById("popupContiSeparati").style.display = "flex";
};
