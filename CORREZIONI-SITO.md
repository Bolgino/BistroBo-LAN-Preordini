# Correzioni del sito LAN-Preordini

Questo ramo porta sul sito LAN-Preordini (pagina cliente, tracker "stato ordine", verifica) le stesse correzioni lato cliente
già fatte sulla versione online (Bolgino/BistroBo-App, file `CORREZIONI.md`), più due nuove trovate con i test del sito (BUG-124 e BUG-125).
Il foglio di stile `main/style.css` è stato allineato a quello online (leggibilità dei temi, UI-01/UI-01b).

Per ogni modifica: file, riga, codice di prima e codice di dopo. Quando un blocco contiene più correzioni è messo sotto la prima e le altre sono indicate con "vedi anche" (BUG-124 è nel blocco della sezione BUG-07, il riepilogo del preordine).

## BUG-05 — Accettazione preordine: presa in carico atomica (una sola cassa), niente comanda se il magazzino non basta

**preordini.js**, riga 642 (prima) → riga 704 (dopo) — vedi anche BUG-44, BUG-54

Prima:

```js
            });
        });

        if (numeroTavolo === null) {
            notifypreordini("Aggiunta comanda annullata.", "warn");
            return; 
        }
    }

    // 1️⃣ Genera numero + lettera per la comanda
    let lettera = "";
    if (p.modalita === "deliveroo" || p.modalita === "sanmatteo") {
        lettera = (window.settings?.letteraPreordini || "D").toUpperCase();
    }
    const numeroBase = await getProssimoNumero(lettera);
    const numeroComandaFinale = lettera ? numeroBase + lettera : numeroBase.toString();

    // 🔥 2️⃣ SCALA INGREDIENTI DAL MAGAZZINO (Come fa la Cassa!)
    if (typeof calcolaRichiesteDaPiatti === "function" && typeof applicaDecrementiIngredienti === "function") {
        const richieste = calcolaRichiesteDaPiatti(p.piatti || []);
        const resIng = await applicaDecrementiIngredienti(richieste);
        if (!resIng.success) {
            notifypreordini("❌ Errore scalo magazzino: " + (resIng.message || "ingredienti insufficienti"), "error");
        }
    }

    // 3️⃣ Usa separaComanda per capire chi deve preparare cosa, dividendo perfettamente i contorni
    const { cibo = [], bere = [], snack = [], extra1 = [], extra2 = [], extra3 = [] } = separaComanda(p.piatti || []);
```

Dopo:

```js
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
```

## BUG-06 — Annulla del cliente: se la cassa ha già preso/accettato l'ordine viene detto che non è più annullabile

**preordini.js**, riga 745 (prima) → riga 852 (dopo) — vedi anche BUG-44, BUG-45, BUG-48, BUG-64

Prima:

```js
        metodoPagamento: metodoPagamento,
        importoContanti: contantiFatti,  // <--- SALVATO NEL DB
        importoPos: posFatti,            // <--- SALVATO NEL DB
        totale: totaleComandaCalcolato,  // <--- SALVATO NEL DB
        preordine: true
    };

    // 9️⃣ Controllo duplicati
    const existing = await db.ref("comande").orderByChild("numero").equalTo(numeroComandaFinale).once("value");
    if (existing.exists()) {
        notifypreordini(`❌ Comanda ${numeroComandaFinale} già presente!`, "error");
        return;
    }

    // Salvataggio ed eliminazione dal preordine
    await db.ref("comande").push(nuovaComanda);
    await preordiniRef.child(id).remove();

    window.comandeNotificate.delete(id);
    localStorage.setItem("comandeNotificate", JSON.stringify([...window.comandeNotificate]));
```

Dopo:

```js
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
```

**preordini.js**, riga 1526 (prima) → riga 1722 (dopo)

Prima:

```js
                btnInviaMain.onclick = async () => {
                    clearInterval(timerAnnullamento);
                    btnInviaMain.disabled = true;
                    btnInviaMain.innerText = "Annullamento...";
                    try {
                        await preordiniRef.child(preordineId).remove();
                        mostraNotificaCentrale("🚫 Ordine annullato!");
                    } catch(err) {}
                    
                    btnInviaMain.innerHTML = "📩 Invia Preordine";
                    btnInviaMain.style.background = "linear-gradient(135deg, #4caf50, #2e7d32)"; 
                    btnInviaMain.disabled = false;
                    btnInviaMain.onclick = onclickOriginale;
```

Dopo:

```js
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
```

## BUG-07 — Preordine: salvati id, sconto e tag dieta del piatto (comanda al prezzo giusto)

**preordini.js**, riga 1434 (prima) → riga 1601 (dopo) — vedi anche BUG-53, BUG-61, BUG-124

Prima:

```js
        } else if (window.currentPreorderMode === "sanmatteo") {
            if (!telValue || telPuro.length < 8) { notifypreordini("⚠ Inserisci un numero di telefono valido (min. 8 cifre)!", "warn"); return; }
            if (document.getElementById("posizioneCliente").value.trim().length < 2) { notifypreordini("⚠ Inserisci una postazione valida!", "warn"); return; }
            if (!document.getElementById("orarioConsegnaCliente").value.trim()) { notifypreordini("⚠ Inserisci l'orario desiderato!", "warn"); return; }
        }

        const piatti = carrelloCliente.map(c => {
            return {
                nome: c.nome, prezzo: c.prezzo, extraPrezzo: c.extraPrezzo || 0, varianti: c.varianti || [],
                contorniScelti: c.contorniScelti || [], ingredienti: c.ingredienti || [], quantita: 1, categoria: c.categoria, isCombo: c.isCombo || false, maxVariantiGratis: c.maxVariantiGratis || 0
            };
        });

        if (piatti.length === 0) { notifypreordini("⚠ Il carrello è vuoto!", "warn"); return; }
        if (!haSoldiGiusti && (isNaN(restoRichiesto) || restoRichiesto <= 0)) { notifypreordini("⚠ Devi indicare soldi giusti o il resto!", "warn"); return; }

        // ================= POPUP DI RIEPILOGO =================
        let html = `<p><b>Nome:</b> ${nome}</p>`;
        if (window.currentPreorderMode === "deliveroo") {
            html += `<p><b>Telefono:</b> ${document.getElementById("telefonoCliente").value}</p>`;
            html += `<p><b>Indirizzo:</b> ${document.getElementById("posizioneCliente").value}</p>`;
            html += `<p><b>Consegna per le:</b> ${document.getElementById("orarioConsegnaCliente").value}</p>`;
        } else if (window.currentPreorderMode === "sanmatteo") {
            html += `<p><b>Telefono:</b> ${document.getElementById("telefonoCliente").value}</p>`;
            html += `<p><b>Postazione:</b> ${document.getElementById("posizioneCliente").value}</p>`;
            html += `<p><b>Orario:</b> ${document.getElementById("orarioConsegnaCliente").value}</p>`;
        } else if (window.currentPreorderMode === "tavolo") {
            const urlP = new URLSearchParams(window.location.search);
            html += `<p><b>Tavolo:</b> ${urlP.get('t')}</p>`;
        }

        html += `<hr><h3>Piatti</h3>`;
        piatti.forEach(p => { html += `<div>${p.quantita}× ${p.nome} — €${p.prezzo.toFixed(2)}</div>`; });
        html += `<hr><p><b>Totale: €${totale.toFixed(2)}</b></p>`;
        if (note) html += `<p><i>Note: ${note}</i></p>`;
        if (restoRichiesto > 0) html += `<p>Resto richiesto: €${restoRichiesto}</p>`;

        document.getElementById("popupRiepilogoContenuto").innerHTML = html;
        document.getElementById("popupRiepilogo").classList.remove("hidden");
```

Dopo:

```js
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
```

## BUG-24 — Tracker: reparto del piatto deciso solo dalla categoria, come in cassa

**stato-ordine.html**, riga 274 (prima) → riga 277 (dopo)

Prima:

```html
                            if (cat === "bevande" || tipo === "bere") repartiReali.bere = true;
                            else if (cat === "extra1" || tipo === "extra1" || cat === "risto") repartiReali.extra1 = true;
                            else if (cat === "extra2" || tipo === "extra2") repartiReali.extra2 = true;
                            else if (cat === "extra3" || tipo === "extra3") repartiReali.extra3 = true;
                            else if (cat === "snack" || cat.includes("fritti") || tipo === "snack" || nomePiatto.includes("patatine") || nomePiatto.includes("fritto")) repartiReali.snack = true;
                            else if (cat !== "servizio") repartiReali.cucina = true; // Tutto il resto è cucina
                        }
                        
                        segnaReparto(p.categoria, p.tipo, p.nome);
```

Dopo:

```html
                            if (cat === "bevande" || tipo === "bere") repartiReali.bere = true;
                            else if (cat === "extra1" || tipo === "extra1" || cat === "risto") repartiReali.extra1 = true;
                            else if (cat === "extra2" || tipo === "extra2") repartiReali.extra2 = true;
                            else if (cat === "extra3" || tipo === "extra3") repartiReali.extra3 = true;
                            else if (cat === "snack" || cat.includes("fritti") || tipo === "snack") repartiReali.snack = true; // BUG-24: niente regola sul nome
                            else if (cat !== "servizio") repartiReali.cucina = true; // Tutto il resto è cucina
                        }
                        
                        segnaReparto(p.categoria, p.tipo, p.nome);
```

## BUG-37 — Note destinazioni OFF: la nota arriva a tutti i reparti (prima solo Cucina + Snack)

**preordini.js**, riga 676 (prima) → riga 774 (dopo)

Prima:

```js
    const statoExtra2 = extra2.length > 0 ? "da fare" : "completato";
    const statoExtra3 = extra3.length > 0 ? "da fare" : "completato";

    // 5️⃣ noteDestinazioni
    let noteDestinazioni = ["cucina"];
    if (window.settings.noteDestinazioniAbilitate) {
        if (p.noteDestinazioni && p.noteDestinazioni.length > 0) {
            noteDestinazioni = p.noteDestinazioni;
        } else {
```

Dopo:

```js
    const statoExtra2 = extra2.length > 0 ? "da fare" : "completato";
    const statoExtra3 = extra3.length > 0 ? "da fare" : "completato";

    // 5️⃣ noteDestinazioni
    // BUG-37: con le destinazioni spente la nota va a tutti i reparti
    let noteDestinazioni = window.settings.noteDestinazioniAbilitate ? ["cucina"] : ["cucina", "bere", "snack", "extra1", "extra2", "extra3"];
    if (window.settings.noteDestinazioniAbilitate) {
        if (p.noteDestinazioni && p.noteDestinazioni.length > 0) {
            noteDestinazioni = p.noteDestinazioni;
        } else {
```

## BUG-44 — Totale della scheda preordine in Cassa = totale vero (sconti, aggiunte, X paga Y)

**preordini.js**, riga 463 (prima) → riga 489 (dopo)

Prima:

```js
        const piattiBere = bere;
        let piattiSnack = snack;

        let totale = 0;
        p.piatti?.forEach(pi => totale += (Number(pi.prezzo || 0) * (pi.quantita || 0)));
        totale = Number(totale.toFixed(2));

        const div = document.createElement("div");
        div.className = "order cassa-preordine";

        div.innerHTML = `
           <div class="order-header" style="flex-direction: column;">
                <div style="display:flex; align-items:center;">
                    <b>${p.nome}</b>
                    ${p.modalita === 'fila' ? `<span style="background:#E91E63; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🚶 In Fila</span>` : ""}
                    ${p.modalita === 'deliveroo' ? `<span style="background:#2196F3; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🛵 Deliveroo</span>` : ""}
                    ${p.modalita === 'sanmatteo' ? `<span style="background:#FFC107; color:#333; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🎪 Evento</span>` : ""}
                    ${p.modalita === 'tavolo' ? `<span style="background:#4CAF50; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🍽️ Tavolo ${p.tavoloPreimpostato}</span>` : ""}
                </div>
                
                <div style="margin-top: 5px; font-weight: normal; font-size: 0.9em; color: #555;">
                    ${p.telefono ? `<div><b>Telefono:</b> ${p.telefono}</div>` : ""}
                    ${p.posizione ? `<div><b>Posizione/Indirizzo:</b> ${p.posizione}</div>` : ""}
                    ${p.orarioConsegna ? `<div><b>Orario consegna:</b> ${p.orarioConsegna}</div>` : ""}
                </div>
            </div>

            <div class="order-body">
                ${piattiCibo.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${pi.nome}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiBere.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${pi.nome}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiSnack.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${pi.nome}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${p.note ? `
                <div style="margin-top:8px;"><i>Note: ${p.note}</i></div>
                ${window.settings.noteDestinazioniAbilitate ? `
                    <div style="margin-top:4px; font-size:0.85em;">
                        <b>Invia note a:</b>
                        ${["cucina", "bere",
```

Dopo:

```js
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
```

## BUG-45 — Tracker: mostra solo i reparti davvero coinvolti (repartiCoinvolti), anche con Snack o Extra spenti

**stato-ordine.html**, riga 262 (prima) → riga 262 (dopo)

Prima:

```html

                // --- 1. SCOPRIAMO QUALI REPARTI SONO REALMENTE COINVOLTI NELL'ORDINE ---
                // Se un reparto non ha piatti associati in questo specifico ordine, rimarrà "false"
                let repartiReali = { cucina: false, bere: false, snack: false, extra1: false, extra2: false, extra3: false };
                
                if (comandaData.piatti) {
                    comandaData.piatti.forEach(p => {
                        function segnaReparto(cat, tipo, nomePiatto) {
                            cat = (cat || "").toLowerCase();
                            tipo = (tipo || "").toLowerCase();
```

Dopo:

```html

                // --- 1. SCOPRIAMO QUALI REPARTI SONO REALMENTE COINVOLTI NELL'ORDINE ---
                // Se un reparto non ha piatti associati in questo specifico ordine, rimarrà "false"
                let repartiReali = { cucina: false, bere: false, snack: false, extra1: false, extra2: false, extra3: false };
                // BUG-45: le comande nuove dicono quali reparti le preparano davvero (dopo i dirottamenti)
                const coinvolti = Array.isArray(comandaData.repartiCoinvolti) ? comandaData.repartiCoinvolti : null;
                if (coinvolti) coinvolti.forEach(r => { if (r in repartiReali) repartiReali[r] = true; });

                if (!coinvolti && comandaData.piatti) {
                    comandaData.piatti.forEach(p => {
                        function segnaReparto(cat, tipo, nomePiatto) {
                            cat = (cat || "").toLowerCase();
                            tipo = (tipo || "").toLowerCase();
```

**stato-ordine.html**, riga 286 (prima) → riga 289 (dopo)

Prima:

```html
                        }
                    });
                }

                // --- 2. GENERIAMO L'HTML SOLO PER I REPARTI CHE HANNO PIATTI ---
                let htmlContent = "";
                let anyDisplayed = false;
                let allReady = true;
```

Dopo:

```html
                        }
                    });
                }

                // BUG-45: un reparto che sta ancora lavorando la comanda va mostrato anche se la categoria dice altro
                [["cucina", "statoCucina"], ["bere", "statoBere"], ["snack", "statoSnack"], ["extra1", "statoExtra1"], ["extra2", "statoExtra2"], ["extra3", "statoExtra3"]]
                    .forEach(([r, k]) => { if (comandaData[k] === "da fare" || comandaData[k] === "in elaborazione") repartiReali[r] = true; });

                // --- 2. GENERIAMO L'HTML SOLO PER I REPARTI CHE HANNO PIATTI ---
                let htmlContent = "";
                let anyDisplayed = false;
                let allReady = true;
```

## BUG-48 — Accettazione preordine: presa in carico atomica (una sola cassa), niente comanda se il magazzino non basta

**preordini.js**, riga 582 (prima) → riga 612 (dopo) — vedi anche BUG-63

Prima:

```js
}

// ===================== AGGIUNGI PREORDINE COME COMANDA E SCALA INGREDIENTI =====================
async function aggiungiPreordineAlleComande(id) {
    const snap = await preordiniRef.child(id).once("value");
    if (!snap.exists()) return;
    const p = snap.val();

    // 0️⃣ CONTROLLO ASPORTO E COMMENTI IN BASE ALLA MODALITÀ
    let isAsporto = false;
    let commentoAsporto = null;
```

Dopo:

```js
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
```

## BUG-53 — Modalità tavolo senza numero nel link: avviso chiaro…

**preordini.js**, riga 913 (prima) → riga 1050 (dopo) — vedi anche BUG-60

Prima:

```js
        ingredientiGlobali = ingredientiDB;
        menuDiv.innerHTML = "";

        // Ordina le chiavi dei menuItems includendo dinamicamente gli Extra abilitati
        const categorieOrdine = ["cibi", "snack", "bevande"];
        if (window.settings.extra1Abilitato) categorieOrdine.push("extra1");
        if (window.settings.extra2Abilitato) categorieOrdine.push("extra2");
        if (window.settings.extra3Abilitato) categorieOrdine.push("extra3");

        menuItems = Object.fromEntries(
            Object.entries(menuData).sort(([, a], [, b]) => {
                const catA = (a.categoria || "cibi").toLowerCase();
```

Dopo:

```js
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
```

**preordini.js**, riga 1196 (prima) → riga 1326 (dopo) — vedi anche BUG-61

Prima:

```js
        oraWrap.style.display = "none";
        // Box informativo di sicurezza per il tavolo (Si adatterà ai temi col CSS)
        const infoBox = document.createElement("div");
        infoBox.id = "tavoloInfoBox";
        infoBox.innerHTML = `🍽️ Stai ordinando per il <b>Tavolo ${tavoloPreimpostato || "Sconosciuto"}</b>. Ti porteremo tutto noi!`;
        document.getElementById("campiDinamiciWrapper").prepend(infoBox);
    }
  
    
    // Permette al cliente di cancellare un piatto se ci ha ripensato
    function rimuoviDalCarrello(index) {
        carrelloCliente.splice(index, 1);
        aggiornaRiepilogoCarrelloUI();
```

Dopo:

```js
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
```

## BUG-58 — Pagina clienti: preordini disattivi se l'impostazione non esiste (come in Admin)

**preordini.js**, riga 847 (prima) → riga 987 (dopo)

Prima:

```js
let menuItems = {};
async function initPreordiniClienti() {
    // 🔹 Controllo impostazioni preordini
    const snapImpostazioni = await db.ref("impostazioni/preordiniAbilitati").once("value");
    const preordiniAbilitati = snapImpostazioni.val() ?? true;
    window.settings.preordiniAbilitati = preordiniAbilitati;

    const inviaBtn = document.getElementById("inviaPreordineBtn");
    const menuDiv = document.getElementById("menuClienti");
```

Dopo:

```js
let menuItems = {};
async function initPreordiniClienti() {
    // 🔹 Controllo impostazioni preordini
    const snapImpostazioni = await db.ref("impostazioni/preordiniAbilitati").once("value");
    const preordiniAbilitati = snapImpostazioni.val() === true; // BUG-58: l'Admin li mostra OFF se la chiave non esiste
    window.settings.preordiniAbilitati = preordiniAbilitati;

    const inviaBtn = document.getElementById("inviaPreordineBtn");
    const menuDiv = document.getElementById("menuClienti");
```

**preordini.js**, riga 1571 (prima) → riga 1779 (dopo)

Prima:

```js
    listenTemaRealtime(); // listener tema

    // 🔹 Controllo preordini abilitati per tab
    db.ref("impostazioni/preordiniAbilitati").once("value").then(snap => {
        const preordiniAbilitati = snap.val() ?? true;

        const preordiniTabBtnCassa = document.getElementById("preordiniTabBtn");
        const preordiniTabBtnAdmin = document.getElementById("preordiniTabBtnAdmin");
```

Dopo:

```js
    listenTemaRealtime(); // listener tema

    // 🔹 Controllo preordini abilitati per tab
    db.ref("impostazioni/preordiniAbilitati").once("value").then(snap => {
        const preordiniAbilitati = snap.val() === true; // BUG-58

        const preordiniTabBtnCassa = document.getElementById("preordiniTabBtn");
        const preordiniTabBtnAdmin = document.getElementById("preordiniTabBtnAdmin");
```

## BUG-61 — Telefono obbligatorio nei preordini: il campo compare e viene chiesto anche in Fila e al Tavolo, letto in tempo reale

**preordini.js**, riga 6 (prima) → riga 6 (dopo) — vedi anche BUG-63

Prima:

```js
window.notificatiCassa = new Set(JSON.parse(localStorage.getItem("notificatiCassa") || "[]"));
window.notificatiAdmin = new Set(JSON.parse(localStorage.getItem("notificatiAdmin") || "[]"));
window.comandeNotificate = new Set(JSON.parse(localStorage.getItem("comandeNotificate") || "[]"));
let carrelloCliente = []; // Qui salveremo i piatti configurati dal cliente
let ingredientiGlobali = {}; // Per avere gli ingredienti sempre a disposizione

// ================================================================
// 🔹 1️⃣ GESTIONE TEMA GLOBALE (Manuale, Stagionale, Notte)
```

Dopo:

```js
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
```

**preordini.js**, riga 857 (prima) → riga 997 (dopo) — vedi anche BUG-115

Prima:

```js


    if (menuDiv) menuDiv.style.visibility = "visible";

    if (!preordiniAbilitati) {
        if (inviaBtn) {
            inviaBtn.disabled = true;
            inviaBtn.innerText = "⚠ Preordini disabilitati";
        }
        if (menuDiv) menuDiv.innerHTML = "<p>I preordini sono disabilitati.</p>";
    } else {
        if (inviaBtn) {
            inviaBtn.disabled = false;
            inviaBtn.innerText = "📩 Invia Preordine";
        }
        if (menuDiv) menuDiv.innerHTML = "";
    }
  if (!menuDiv) return;

  totale = 0;

  // 🔹 Applica tema dal DB prima di mostrare tutto
  applicaTemaDaDatabase();
    // Legge la nuova impostazione
    const snapInfo = await db.ref("impostazioni/preordiniRichiediInfo").once("value");
    window.settings.preordiniRichiediInfo = snapInfo.exists() ? snapInfo.val() : false;
    

    // 🟢 AGGIUNGI QUESTE DUE RIGHE ESATTAMENTE QUI:
    const snapExtra = await db.ref("impostazioni/sistemaExtraAbilitato").once("value");
    window.settings.sistemaExtraAbilitato = snapExtra.exists() ? snapExtra.val() : true;
```

Dopo:

```js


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
```

**preordini.js**, riga 1496 (prima) → riga 1691 (dopo)

Prima:

```js
            } else if (window.currentPreorderMode === "tavolo") {
                const urlP = new URLSearchParams(window.location.search);
                preordine.tavoloPreimpostato = urlP.get('t');
            }

            try {
                const nuovoPreordineRef = await preordiniRef.push(preordine);
                const preordineId = nuovoPreordineRef.key;
```

Dopo:

```js
            } else if (window.currentPreorderMode === "tavolo") {
                const urlP = new URLSearchParams(window.location.search);
                preordine.tavoloPreimpostato = urlP.get('t');
            }
            if (!preordine.telefono && window.settings.preordiniRichiediInfo === true && telValue) preordine.telefono = telValue; // BUG-61

            try {
                const nuovoPreordineRef = await preordiniRef.push(preordine);
                const preordineId = nuovoPreordineRef.key;
```

## BUG-98 — Chiusura servizio spenta: i reparti tornano aperti (prima restavano bloccati senza tasto RIAPRI)

**preordini.js**, riga 55 (prima) → riga 68 (dopo)

Prima:

```js
    db.ref("impostazioni/modalitaNotte").on("value", snap => { modalitaNotteDB = snap.val() === true; valutaEApplicaTemaFinale(); });
    setInterval(valutaEApplicaTemaFinale, 60000);
}
// Ascolta le chiusure globali anche dal file dei preordini
db.ref("impostazioni/chiusuraServizio/chiusi").on("value", snap => {
    window.repartiChiusi = snap.val() || {};
    // Richiama istantaneamente la funzione di blocco senza dover riscaricare il menù
    if (typeof window.aggiornaDisponibilitaPiatti === "function") {
        window.aggiornaDisponibilitaPiatti();
    }
```

Dopo:

```js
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
```

**preordini.js**, riga 899 (prima) → riga 1034 (dopo)

Prima:

```js
        
        // Salviamo subito in memoria globale per i controlli istantanei
        window.menuPreordini = snapMenu.val() || {};
        window.ingredientiPreordini = snapIngredienti.val() || {};
        window.repartiChiusi = imp.chiusuraServizio?.chiusi || {};
        
        window.settings.snackAbilitato = imp.snackAbilitato === true;
        window.settings.extra1Abilitato = imp.extra1Abilitato === true;
        window.settings.extra2Abilitato = imp.extra2Abilitato === true;
        window.settings.extra3Abilitato = imp.extra3Abilitato === true;
```

Dopo:

```js
        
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
```

## BUG-105 — Pagina clienti già aperta: prezzi e sconti si aggiornano quando l'Admin li cambia (prima restavano quelli dell'apertura)

**preordini.js**, riga 1331 (prima) → riga 1462 (dopo)

Prima:

```js
            aggiornaRiepilogoCarrelloUI();
        }
    };

    // Listener realtime combinato che si basa sulla memoria globale!
    db.ref("menu").on("value", snapMenu => {
        window.menuPreordini = snapMenu.val() || {};
        if (typeof window.aggiornaDisponibilitaPiatti === "function") {
            window.aggiornaDisponibilitaPiatti();
        }
    });
```

Dopo:

```js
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
```

## BUG-115 — Pagina cliente: un solo punto decide il bottone "Invia Preordine" (preordini spenti → "Preordini disabilitati"; modalità del link spenta → "Questa modalità è disabilitata")

**preordini.js**, riga 80 (prima) → riga 94 (dopo)

Prima:

```js
// ========== 2️⃣ PARTE INTERNA (CASSA + ADMIN) ====================
// ================================================================

// 🔹 Aggiornamento realtime preordiniAbilitati
db.ref("impostazioni/preordiniAbilitati").on("value", snap => {
    const val = snap.val() ?? false;
    window.settings.preordiniAbilitati = val;
```

Dopo:

```js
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
```

**preordini.js**, riga 89 (prima) → riga 113 (dopo)

Prima:

```js
    const inviaBtn = document.getElementById("inviaPreordineBtn");
    const menuDiv = document.getElementById("menuClienti");
    if (menuDiv) menuDiv.style.visibility = "hidden";

    if (inviaBtn) {
        inviaBtn.disabled = !val;
        inviaBtn.innerText = val ? "📩 Invia Preordine" : "⚠ Preordini disabilitati";
    }
    if (menuDiv) {
        // Mostra sempre il div
        menuDiv.style.visibility = "visible";
```

Dopo:

```js
    const inviaBtn = document.getElementById("inviaPreordineBtn");
    const menuDiv = document.getElementById("menuClienti");
    if (menuDiv) menuDiv.style.visibility = "hidden";

    if (inviaBtn) aggiornaBottoneInvioCliente(); // BUG-115
    if (menuDiv) {
        // Mostra sempre il div
        menuDiv.style.visibility = "visible";
```

**preordini.js**, riga 1143 (prima) → riga 1284 (dopo)

Prima:

```js
    // 🔹 CONTROLLO BLOCCO DELLA SINGOLA MODALITÀ DALL'ADMIN
    db.ref("impostazioni/modPreordini/" + mode).on("value", snap => {
        const modeEnabled = snap.exists() ? snap.val() : false;
        
        if (!modeEnabled || !window.settings.preordiniAbilitati) {
            if (inviaBtn) {
                inviaBtn.disabled = true;
                inviaBtn.innerText = "⚠ Questa modalità è disabilitata";
                inviaBtn.style.background = "#999";
            }
        } else {
            if (inviaBtn) {
                inviaBtn.disabled = false;
                inviaBtn.innerText = "📩 Invia Preordine";
                inviaBtn.style.background = "linear-gradient(135deg, #4caf50, #2e7d32)";
            }
        }
    });

    // 🔹 AUTO-CONFIGURAZIONE DELL'INTERFACCIA CLIENTE IN BASE ALLA MODALITÀ
    const nomeInp = document.getElementById("nomeCliente");
```

Dopo:

```js
    // 🔹 CONTROLLO BLOCCO DELLA SINGOLA MODALITÀ DALL'ADMIN
    db.ref("impostazioni/modPreordini/" + mode).on("value", snap => {
        const modeEnabled = snap.exists() ? snap.val() : false;
        
        window.__modoPreordineAttivo = !!modeEnabled;
        aggiornaBottoneInvioCliente(); // BUG-115
    });

    // 🔹 AUTO-CONFIGURAZIONE DELL'INTERFACCIA CLIENTE IN BASE ALLA MODALITÀ
    const nomeInp = document.getElementById("nomeCliente");
```

## BUG-120 — Lista dei preordini: due aggiornamenti ravvicinati non disegnano più insieme "Nessun preordine" e le schede (vale solo l'ultimo)

**preordini.js**, riga 231 (prima) → riga 252 (dopo)

Prima:

```js
    const lista = document.getElementById("listaPreordiniAdmin");
    if (!lista) return;
    // salva sempre lo stato attuale
    ultimiPreordini = data;
    lista.innerHTML = "";

    // Leggi impostazione asporto dal DB
    const snapAsporto = await db.ref("impostazioni/asportoAbilitato").once("value");
    const asportoAbilitato = snapAsporto.exists() && snapAsporto.val() === true;
    
    let ids = Object.keys(data || {});
    if (window.settings.ordinaPreordini) {
        ids.sort((a, b) => data[b].timestamp - data[a].timestamp); // nuovi prima
```

Dopo:

```js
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
```

## BUG-125 — Menu combo scontato: nel carrello del cliente lo sconto veniva applicato due volte (totale più basso di quello della cassa)

**preordini.js**, riga 2346 (prima) → riga 2554 (dopo)

Prima:

```js

// 2. Salva il piatto e i contorni nel carrello (riscritto per includere correttamente gli sconti)
window.aggiungiComboCarrelloCliente = function(piattoCombo, idCombo, contorniDaSalvare, extraComboCalcolato) {
    // FIX: Calcoliamo subito il prezzo scontato come facciamo nell'aggiunta rapida
    const prezzoBaseScontato = calcolaPrezzoConScontoPerPiattoSingolo(piattoCombo); 

    carrelloCliente.push({
        id: idCombo,
        nome: piattoCombo.nome,
```

Dopo:

```js

// 2. Salva il piatto e i contorni nel carrello (riscritto per includere correttamente gli sconti)
window.aggiungiComboCarrelloCliente = function(piattoCombo, idCombo, contorniDaSalvare, extraComboCalcolato) {
    // FIX: Calcoliamo subito il prezzo scontato come facciamo nell'aggiunta rapida
    // BUG-125: nel carrello va il prezzo PURO del menu (come nell'aggiunta rapida): lo sconto lo applica
    // calcolaPrezzoConScontoPerPiatto leggendo "sconto". Prima il prezzo era già scontato e lo sconto veniva applicato due volte.
    const prezzoBaseScontato = Number(piattoCombo.prezzo) || 0; 

    carrelloCliente.push({
        id: idCombo,
        nome: piattoCombo.nome,
```

**preordini.js**, riga 2490 (prima) → riga 2701 (dopo)

Prima:

```js
                contorniDaSalvare.push({
                    id: c.id, 
                    nome: c.nome,
                    prezzoOriginale: c.prezzoBase,
                    prezzoPagato: (index >= maxGratis) ? c.prezzoBase : 0, 
                    isGratis: (index < maxGratis),
                    categoria: menuItems[c.id]?.categoria || "cibi",
                    tags: c.tags || {}
                });
            });

            const prezzoBaseScontato = calcolaPrezzoConScontoPerPiattoSingolo(piattoCombo); 

            // Inseriamo il piatto combo configurato nel carrello dei preordini
            carrelloCliente.push({
                id: piattoCombo.id || statoComboCliente.piattoId,
```

Dopo:

```js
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
```

## Altre modifiche di allineamento alla versione online

**preordini.js**, riga 199 (prima) → riga 220 (dopo)

Prima:

```js
            conteggio[key].count++;
        });
        const varTxt = Object.values(conteggio).map(v => {
            let qTxt = v.count > 1 ? `${v.count}x ` : "";
            return v.tipo === "aggiunta" ? `<span style="color:green; font-weight:bold;">+ ${qTxt}${v.nome}</span>` : `<span style="color:red; font-weight:bold;">- Senza ${v.nome}</span>`;
        }).join(", ");
        html += `<div style="font-size:0.8em; color:#333; margin-top:2px;">${varTxt}</div>`;
    }
    // Contorni e relative varianti
```

Dopo:

```js
            conteggio[key].count++;
        });
        const varTxt = Object.values(conteggio).map(v => {
            let qTxt = v.count > 1 ? `${v.count}x ` : "";
            return v.tipo === "aggiunta" ? `<span style="color:green; font-weight:bold;">+ ${qTxt}${escapeHtml(v.nome)}</span>` : `<span style="color:red; font-weight:bold;">- Senza ${escapeHtml(v.nome)}</span>`;
        }).join(", ");
        html += `<div style="font-size:0.8em; color:#333; margin-top:2px;">${varTxt}</div>`;
    }
    // Contorni e relative varianti
```

**preordini.js**, riga 216 (prima) → riga 237 (dopo)

Prima:

```js
                    conteggioC[key].count++;
                });
                cVarTxt = " <small style='color:#777;'>(" + Object.values(conteggioC).map(v => {
                    let qTxt = v.count > 1 ? `${v.count}x ` : "";
                    return v.tipo === "aggiunta" ? `<span style="color:green; font-weight:bold;">+${qTxt}${v.nome}</span>` : `<span style="color:red; font-weight:bold;">-${v.nome}</span>`;
                }).join(", ") + ")</small>";
            }
            return `↳ ${c.nome}${cVarTxt}`;
        }).join("<br>");
        html += `<div style="font-size:0.85em; color:#d9534f; font-weight:bold; margin-top:3px;">Contorni:<br>${cTxt}</div>`;
    }
    return html;
```

Dopo:

```js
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
```

**preordini.js**, riga 270 (prima) → riga 294 (dopo)

Prima:

```js
        const piattiBere = bere;
        let piattiSnack = snack;
        
        let totale = 0;
        [...piattiCibo, ...piattiBere, ...piattiSnack].forEach(pi => {
            if (typeof calcolaPrezzoConSconto === "function") {
                totale += calcolaPrezzoConSconto(pi);
            } else {
                totale += (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)) * (pi.quantita || 1);
            }
        });
```

Dopo:

```js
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
```

**preordini.js**, riga 283 (prima) → riga 308 (dopo)

Prima:

```js
        div.innerHTML = `
        
            <div class="order-header" style="flex-direction: column;">
                <div style="display:flex; align-items:center;">
                    <b>${p.nome}</b>
                    ${p.modalita === 'fila' ? `<span style="background:#E91E63; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🚶 In Fila</span>` : ""}
                    ${p.modalita === 'deliveroo' ? `<span style="background:#2196F3; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🛵 Deliveroo</span>` : ""}
                    ${p.modalita === 'sanmatteo' ? `<span style="background:#FFC107; color:#333; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🎪 Evento</span>` : ""}
                    ${p.modalita === 'tavolo' ? `<span style="background:#4CAF50; color:white; padding:2px 6px; border-radius:4px; font-size:0.8em; margin-left:8px;">🍽️ Tavolo ${p.tavoloPreimpostato}</span>` : ""}
                </div>
                
                <div style="margin-top: 5px; font-weight: normal; font-size: 0.9em; color: #555;">
                    ${p.telefono ? `<div><b>Telefono:</b> ${p.telefono}</div>` : ""}
                    ${p.posizione ? `<div><b>Posizione/Indirizzo:</b> ${p.posizione}</div>` : ""}
                    ${p.orarioConsegna ? `<div><b>Orario consegna:</b> ${p.orarioConsegna}</div>` : ""}
                </div>
            </div>

            <div class="order-body">
                ${piattiCibo.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${pi.nome}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiBere.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${pi.nome}</b> (€${formattaPrezzoSingolo(pi)})
                        
                        ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${piattiSnack.map(pi => `
                    <div style="margin-bottom:6px;">
                        <b>${pi.quantita}× ${pi.nome}</b> (€${formattaPrezzoSingolo(pi)})
                       ${generaHtmlVariantiPreordine(pi)}
                    </div>
                `).join("")}
                ${p.note ? `
                <div style="margin-top:8px;"><i>Note: ${p.note}</i></div>
                ${window.settings.noteDestinazioniAbilitate ? `
                    <div style="margin-top:4px; font-size:0.85em;">
                        <b>Invia note a:</b>
                        ${["cucina", "bere",
```

Dopo:

```js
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
```

**preordini.js**, riga 620 (prima) → riga 682 (dopo)

Prima:

```js
            modal.style.textAlign = "center";
            
            modal.innerHTML = `
                <h3 style="margin-bottom: 15px; color: #333;">🪑 Numero Tavolo</h3>
                <p style="font-size: 0.9em; color: #555; margin-bottom: 15px;">Inserisci il tavolo per il preordine di <b>${p.nome}</b></p>
                <input type="text" id="inputTavoloModale" placeholder="Es. 12" style="width: 100%; box-sizing: border-box; padding: 10px; margin-bottom: 20px; border: 1px solid #ccc; border-radius: 6px; font-size: 1.1rem; text-align: center; outline: none;">
                <div class="modal-actions" style="display: flex; gap: 10px;">
                    <button class="btn-chiudi" id="btnAnnullaTavolo" style="flex: 1; margin: 0;">Annulla</button>
                    <button class="btn-salva" id="btnConfermaTavolo" style="flex: 1; margin: 0; background-color: #4CAF50;">Conferma</button>
```

Dopo:

```js
            modal.style.textAlign = "center";
            
            modal.innerHTML = `
                <h3 style="margin-bottom: 15px; color: #333;">🪑 Numero Tavolo</h3>
                <p style="font-size: 0.9em; color: #555; margin-bottom: 15px;">Inserisci il tavolo per il preordine di <b>${escapeHtml(p.nome)}</b></p>
                <input type="text" id="inputTavoloModale" placeholder="Es. 12" style="width: 100%; box-sizing: border-box; padding: 10px; margin-bottom: 20px; border: 1px solid #ccc; border-radius: 6px; font-size: 1.1rem; text-align: center; outline: none;">
                <div class="modal-actions" style="display: flex; gap: 10px;">
                    <button class="btn-chiudi" id="btnAnnullaTavolo" style="flex: 1; margin: 0;">Annulla</button>
                    <button class="btn-salva" id="btnConfermaTavolo" style="flex: 1; margin: 0; background-color: #4CAF50;">Conferma</button>
```

**preordini.js**, riga 710 (prima) → riga 809 (dopo)

Prima:

```js
    let posFatti = 0;
    
    let totaleComandaCalcolato = 0;
    (p.piatti || []).forEach(pi => {
        if (typeof calcolaPrezzoConSconto === "function") { totaleComandaCalcolato += calcolaPrezzoConSconto(pi); } 
        else { totaleComandaCalcolato += (Number(pi.prezzo || 0) + Number(pi.extraPrezzo || 0)) * (pi.quantita || 1); }
    });

    if (metodoPagamento === "misto" && p.importoContanti !== undefined && p.importoPos !== undefined) {
        contantiFatti = p.importoContanti;
        posFatti = p.importoPos;
```

Dopo:

```js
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
```

**preordini.js**, riga 2442 (prima) → riga 2652 (dopo)

Prima:

```js
                costoGruppo = (Math.floor(g.count / x) * y) + (g.count % x) * g.prezzoBase;
            }
        }
        totaleExtra += Math.max(0, costoGruppo);
    });

    const extraEl = document.getElementById("totaleExtraCombo");
    if(extraEl) extraEl.innerText = totaleExtra.toFixed(2);
```

Dopo:

```js
                costoGruppo = (Math.floor(g.count / x) * y) + (g.count % x) * g.prezzoBase;
            }
        }
        totaleExtra += Math.max(0, costoGruppo);
        g.costoUnitario = Math.max(0, costoGruppo) / g.count; // prezzo scontato di ogni contorno del gruppo (serve a prezzoPagato)
    });

    const extraEl = document.getElementById("totaleExtraCombo");
    if(extraEl) extraEl.innerText = totaleExtra.toFixed(2);
```

**verifica.html**, riga 70 (prima) → riga 70 (dopo)

Prima:

```html
            try {
                btnVerifica.disabled = true;
                btnVerifica.innerText = "Cottura in corso...";

                // Sblocca l'utente inviando il token di sicurezza
                await db.ref("utenti/" + uid).update({ 
                    email_verificata: true,
                    token_inserito: token 
                });
```

Dopo:

```html
            try {
                btnVerifica.disabled = true;
                btnVerifica.innerText = "Cottura in corso...";

                // 1. Controlla che l'account esista e che il token del link sia quello salvato
                let datiUtente = null;
                try {
                    const snap = await db.ref("utenti/" + uid).once("value");
                    if (!snap.exists()) {
                        showStatus("❌", "Link non valido o scaduto.", "text-red-400");
                        return;
                    }
                    datiUtente = snap.val();
                } catch (errLettura) {
                    // Se le regole del database non permettono la lettura, decide la regola di scrittura
                    datiUtente = null;
                }

                if (datiUtente) {
                    if (datiUtente.email_verificata === true) {
                        showStatus("✅", "Email già verificata. Puoi accedere.", "text-green-400");
                        btnTorna.classList.remove('hidden');
                        document.getElementById('footer-links').classList.add('hidden');
                        return;
                    }
                    if (!datiUtente.token_verifica || datiUtente.token_verifica !== token) {
                        showStatus("⚠️", "Impossibile verificare l'account. Il codice potrebbe essere errato o già utilizzato.", "text-yellow-400");
                        return;
                    }
                }

                // 2. Sblocca l'utente inviando il token di sicurezza
                await db.ref("utenti/" + uid).update({
                    email_verificata: true,
                    token_inserito: token 
                });
```

