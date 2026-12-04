// Assistant Mayem flottant, à intégrer dans une page bancaire (web, mobile web) en une ligne :
//   <script src="https://…/assistant.js" data-telephone="2376XXXXXXXX" defer></script>
// La personne écrit (ou dit, si le navigateur reconnaît la voix sur l'appareil) sa demande ; le noyau de Mayem la
// comprend, interroge la banque et répond, comme sur l'USSD, et la conversation continue sur les autres canaux.
// Sécurité : tout est dans un Shadow DOM, construit en nœuds texte (jamais innerHTML) ; de la page, seules les
// couleurs, la police et l'arrondi des boutons sont lus, jamais un texte ni un champ ; le seul appel réseau va à
// l'adresse Mayem d'où vient ce script ; aucun texte n'est gardé dans le navigateur.
(() => {
  if (window.__mayemAssistant) return;
  window.__mayemAssistant = true;
  // Posé par une balise, le script connaît son adresse ; posé par l'extension ou un favori, c'est celle de Mayem
  const script = document.currentScript;
  const adresse = new URL('v1/middleware', script?.src || 'https://mayem-passerelle.mayem.workers.dev/assistant.js').href;
  // Le numéro du compte vient de la page qui intègre le bouton ; à défaut, on le demande
  const telephone = script?.dataset.telephone || (prompt('Numéro du compte (ex. 2376XXXXXXXX)') || '').replace(/\D/g, '');
  let session = crypto.randomUUID();
  // Un même assistant pour jouer chaque canal : la réponse suit les contraintes du canal choisi
  const CANAUX = {
    web: { nom: 'Web', type: 'text', contraintes: { max_chars: 2000, charset: 'utf8', mode: 'free', timeout_ms: 10000 } },
    mobile: { nom: 'Mobile', type: 'text', contraintes: { max_chars: 1000, charset: 'utf8', mode: 'free', timeout_ms: 10000 } },
    ussd: { nom: 'USSD', type: 'menu', contraintes: { max_chars: 182, charset: 'gsm7', mode: 'menu', timeout_ms: 3000 }, appel: true },
    sms: { nom: 'SMS', type: 'text', contraintes: { max_chars: 459, charset: 'gsm7', mode: 'free', timeout_ms: 10000 } },
    ivr: { nom: 'Vocal (touches)', type: 'dtmf', contraintes: { max_chars: 400, charset: 'utf8', mode: 'voice', timeout_ms: 8000 }, appel: true },
  };
  let canal = 'web';

  const transparent = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);
  const rgb = (c) => (c.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
  const lumiere = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  const saturee = (c) => { const [r, g, b] = rgb(c); return Math.max(r, g, b) - Math.min(r, g, b) > 40; };

  // Caméléon : la couleur de marque est celle des boutons, de l'en-tête ou des liens ; la forme suit l'arrondi des boutons
  function theme() {
    const style = (el) => (el ? getComputedStyle(el) : null);
    const candidats = ['button', '[role=button]', 'header', 'nav', '.btn', 'a'].flatMap((s) => [...document.querySelectorAll(s)].slice(0, 6));
    let accent = '#0f6b5c';
    for (const el of candidats) {
      const s = style(el);
      const c = [s.backgroundColor, s.color].find((x) => !transparent(x) && saturee(x));
      if (c) { accent = c; break; }
    }
    const bouton = style(document.querySelector('button'));
    const rayon = bouton ? parseFloat(bouton.borderRadius) || 12 : 12;
    const corps = style(document.body);
    const fond = transparent(corps.backgroundColor) ? 'rgb(255,255,255)' : corps.backgroundColor;
    const sombre = lumiere(rgb(fond)) < 0.45;
    return { accent, surAccent: lumiere(rgb(accent)) > 0.6 ? '#111' : '#fff', rayon: Math.min(rayon, 24), police: corps.fontFamily,
      fond: sombre ? '#1c1f24' : '#ffffff', texte: sombre ? '#eef0f3' : '#1b1d21', bulle: sombre ? '#2a2e35' : '#f1f3f5' };
  }

  const hote = document.createElement('div');
  hote.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483000';
  const racine = hote.attachShadow({ mode: 'closed' });
  const el = (balise, attributs = {}, enfants = []) => {
    const n = document.createElement(balise);
    for (const [k, v] of Object.entries(attributs)) k === 'texte' ? (n.textContent = v) : n.setAttribute(k, v);
    for (const e of enfants) n.append(e);
    return n;
  };
  const svg = (chemin) => {
    const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    n.setAttribute('viewBox', '0 0 24 24'); n.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', chemin); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '2'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    n.append(p);
    return n;
  };
  const ICONES = {
    aide: 'M4 13v-1a8 8 0 0 1 16 0v1M4 13a2 2 0 0 1 2-2h1v6H6a2 2 0 0 1-2-2zm16 0a2 2 0 0 0-2-2h-1v6h1a2 2 0 0 0 2-2zM17 17v1a3 3 0 0 1-3 3h-2',
    fermer: 'M6 6l12 12M18 6L6 18', envoyer: 'M4 12l16-8-6 16-2-7-8-1z', micro: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  };

  const css = el('style');
  const bouton = el('button', { class: 'rond', 'aria-label': 'Ouvrir l\'assistant Mayem', 'aria-expanded': 'false' }, [svg(ICONES.aide)]);
  const fil = el('div', { class: 'fil', role: 'log', 'aria-live': 'polite' });
  const saisie = el('input', { type: 'text', placeholder: 'Écrivez votre demande…', 'aria-label': 'Votre demande', maxlength: '300', autocomplete: 'off' });
  const micro = el('button', { class: 'outil', 'aria-label': 'Parler', hidden: '' }, [svg(ICONES.micro)]);
  const envoyer = el('button', { class: 'outil plein', 'aria-label': 'Envoyer' }, [svg(ICONES.envoyer)]);
  const fermer = el('button', { class: 'outil', 'aria-label': 'Fermer l\'assistant' }, [svg(ICONES.fermer)]);
  const choixCanal = el('select', { class: 'canal', 'aria-label': 'Canal' }, Object.entries(CANAUX).map(([code, c]) => el('option', { value: code, texte: c.nom })));
  const panneau = el('section', { class: 'panneau', role: 'dialog', 'aria-label': 'Assistant Mayem', hidden: '' }, [
    el('header', {}, [el('span', { class: 'point' }), el('strong', { texte: 'Assistant Mayem' }), choixCanal, fermer]),
    fil,
    el('form', {}, [saisie, micro, envoyer]),
  ]);
  racine.append(css, panneau, bouton);

  function habiller() {
    const t = theme();
    css.textContent = `
      :host{all:initial}*{box-sizing:border-box;font-family:${t.police || 'system-ui,sans-serif'}}
      button{cursor:pointer;border:0;font:inherit}svg{width:22px;height:22px}
      .rond{width:58px;height:58px;border-radius:50%;background:${t.accent};color:${t.surAccent};display:grid;place-items:center;
        box-shadow:0 8px 24px rgba(0,0,0,.25);transition:transform .2s}.rond:hover{transform:scale(1.06)}
      .rond:focus-visible,.outil:focus-visible,input:focus-visible{outline:3px solid ${t.accent};outline-offset:2px}
      .panneau{position:absolute;right:0;bottom:72px;width:min(360px,calc(100vw - 32px));height:min(520px,calc(100vh - 120px));
        display:flex;flex-direction:column;background:${t.fond};color:${t.texte};border-radius:${t.rayon + 6}px;
        box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden;transform-origin:bottom right;animation:ouvrir .22s ease-out}
      .panneau[hidden]{display:none}@keyframes ouvrir{from{opacity:0;transform:scale(.85)}to{opacity:1;transform:none}}
      header{display:flex;align-items:center;gap:10px;padding:14px 14px 14px 18px;background:${t.accent};color:${t.surAccent}}
      header strong{flex:1;font-size:15px}.point{width:9px;height:9px;border-radius:50%;background:#3ddc84}
      header .outil{color:inherit;background:transparent}
      .canal{font:inherit;font-size:12px;padding:5px 6px;border-radius:8px;border:1px solid currentColor;background:transparent;color:inherit}
      .canal option{color:#111}.note{align-self:center;font-size:12px;opacity:.65}
      .fil{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;font-size:14px;line-height:1.45}
      .msg{max-width:85%;padding:10px 13px;border-radius:${t.rayon}px;white-space:pre-line;word-wrap:break-word}
      .mayem{background:${t.bulle};align-self:flex-start;border-bottom-left-radius:4px}
      .moi{background:${t.accent};color:${t.surAccent};align-self:flex-end;border-bottom-right-radius:4px}
      .choix{display:flex;flex-wrap:wrap;gap:6px}.choix button{padding:6px 11px;border-radius:999px;background:transparent;
        border:1px solid ${t.accent};color:inherit;font-size:13px}
      .attente{opacity:.6;font-style:italic}
      form{display:flex;gap:8px;padding:12px;border-top:1px solid rgba(127,127,127,.2)}
      input{flex:1;min-width:0;padding:11px 13px;border-radius:${t.rayon}px;border:1px solid rgba(127,127,127,.35);
        background:transparent;color:inherit;font-size:14px}
      .outil{width:40px;height:40px;border-radius:${t.rayon}px;display:grid;place-items:center;background:${t.bulle};color:${t.texte}}
      .outil[hidden]{display:none}.plein{background:${t.accent};color:${t.surAccent}}
      .ecoute{animation:pulse 1s infinite}@keyframes pulse{50%{opacity:.4}}`;
  }

  function dire(texte, qui, options = []) {
    const bulle = el('div', { class: `msg ${qui}`, texte });
    fil.append(bulle);
    if (options.length) {
      const choix = el('div', { class: 'choix' }, options.map((o, i) => {
        const b = el('button', { type: 'button', texte: o });
        b.addEventListener('click', () => demander(String(i + 1), o));
        return b;
      }));
      fil.append(choix);
    }
    fil.scrollTop = fil.scrollHeight;
    return bulle;
  }

  let occupe = false;
  async function demander(texte, affiche = texte, debut = false) {
    if (occupe || (!texte.trim() && !debut)) return;
    occupe = true;
    if (affiche) dire(affiche, 'moi');
    const attente = dire('…', 'mayem attente');
    try {
      const c = CANAUX[canal];
      const corps = { trace_id: crypto.randomUUID(), team_id: 'mayem', channel: canal, session_id: canal === 'sms' ? null : session, phone: telephone,
        language: null, input: { type: c.type, text: texte }, constraints: c.contraintes };
      const reponse = await fetch(adresse, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corps), credentials: 'omit' });
      const r = await reponse.json();
      attente.remove();
      dire(String(r?.response?.text || ''), 'mayem', Array.isArray(r?.response?.options) ? r.response.options.map(String) : []);
    } catch {
      attente.remove();
      dire('Le service ne répond pas. Réessayez dans un instant.', 'mayem');
    }
    occupe = false;
  }

  function ouvrir(oui) {
    panneau.hidden = !oui;
    bouton.setAttribute('aria-expanded', String(oui));
    if (oui) {
      habiller();
      if (!fil.childElementCount) demander('bonjour', '');
      saisie.focus();
    } else bouton.focus();
  }

  // Changer de canal : même numéro, la conversation continue ; l'USSD et le vocal ouvrent un nouvel appel, sur le menu
  choixCanal.addEventListener('change', () => {
    canal = choixCanal.value;
    fil.append(el('div', { class: 'note', texte: `Canal : ${CANAUX[canal].nom}` }));
    if (CANAUX[canal].appel) { session = crypto.randomUUID(); demander('', '', true); }
  });
  bouton.addEventListener('click', () => ouvrir(panneau.hidden));
  fermer.addEventListener('click', () => ouvrir(false));
  panneau.addEventListener('keydown', (e) => { if (e.key === 'Escape') ouvrir(false); });
  panneau.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const t = saisie.value; saisie.value = ''; demander(t); });

  // Micro : seulement si le navigateur reconnaît la voix sur l'appareil, sans rien envoyer à un tiers
  const Reconnaissance = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (Reconnaissance && typeof Reconnaissance.available === 'function') {
    Reconnaissance.available({ langs: ['fr-FR'], processLocally: true }).then((etat) => {
      if (etat !== 'available') return;
      micro.hidden = false;
      micro.addEventListener('click', () => {
        const r = new Reconnaissance();
        r.lang = 'fr-FR'; r.processLocally = true; r.interimResults = false;
        micro.classList.add('ecoute');
        r.onresult = (e) => { saisie.value = e.results[0][0].transcript; };
        r.onend = () => { micro.classList.remove('ecoute'); if (saisie.value) { const t = saisie.value; saisie.value = ''; demander(t); } };
        r.start();
      });
    }, () => {});
  }

  // La page change de thème : le bouton suit
  new MutationObserver(habiller).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'], subtree: false });
  (document.body ? Promise.resolve() : new Promise((ok) => addEventListener('DOMContentLoaded', ok))).then(() => { habiller(); document.body.append(hote); });
})();
