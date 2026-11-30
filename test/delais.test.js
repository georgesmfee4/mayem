// Mayem en ligne tient dans le temps de calcul permis à une requête et dans le délai de chaque canal : comprendre une
// demande ne refait pas à chaque tour le découpage des formulations, une banque muette ne fait pas attendre au-delà du
// délai du canal, une lecture n'est faite qu'une fois par tour, et une panne passagère est réessayée. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comprendre } from '../core/comprendre.ts';
import { banqueSimulee } from '../service/banque.ts';
import { creerPasserelle } from '../service/passerelle.ts';
import { banqueDistante } from '../fixtures/services/banque-distante.js';
import { chargerContexte } from '../tools/conversation.js';

const lire = (chemin) => JSON.parse(readFileSync(new URL(chemin, import.meta.url), 'utf8'));
const pack = lire('../packs/bum/pack.json');
const profil = lire('../profiles/safinum.json');
const CLE = 'sbx_essai_fictive';
const ctx = chargerContexte('bum', banqueSimulee(lire('../service/banque-essai.json')));

function monter(intercepter = (url, init, suite) => suite(url, init)) {
  const banque = banqueDistante({ cle: CLE });
  const base = profil.middleware.banque.base;
  const suite = (url, init) => banque.traiter(new Request(String(url).replace(base, 'http://banque.test/api/v1'), init));
  const passerelle = creerPasserelle({ ctx, pack, profil, appeler: (url, init) => intercepter(url, init, suite), cleBanque: CLE });
  let n = 0;
  async function tour(texte, { canal = 'web', delai = canal === 'ussd' ? 3000 : 10000 } = {}) {
    const trace = `trace-${++n}`;
    const corps = {
      trace_id: trace, team_id: 'mayem', channel: canal, session_id: `session-${canal}`, phone: '237690000001', language: 'fr',
      input: { type: canal === 'ussd' ? 'menu' : 'text', text: texte },
      constraints: { max_chars: canal === 'ussd' ? 182 : 2000, charset: canal === 'ussd' ? 'gsm7' : 'utf8', timeout_ms: delai },
    };
    const debut = Date.now();
    const reponse = await passerelle.traiter(new Request('http://mayem.test/v1/middleware', { method: 'POST', body: JSON.stringify(corps) }));
    assert.equal(reponse.status, 200, 'toujours une réponse au contrat, jamais une page d\'erreur');
    const r = await reponse.json();
    assert.equal(typeof r.response.text, 'string');
    return { ...r, duree: Date.now() - debut, appels: banque.appels.filter((a) => a.trace === trace) };
  }
  return { tour };
}

test('comprendre une demande reste bien en dessous du temps de calcul permis à une requête en ligne', () => {
  const formulations = ctx.lexiques.flatMap((l) => l.formulations || []).map((f) => f.texte);
  const demandes = [...formulations, ...pack.phrases.slice(0, 300).map((p) => p.fr), 'solde', '5000', 'Envoie 5 000 à Pierre'];
  const carnet = [{ id: '1', nom: 'Pierre Owona', alias: ['pierre'], telephone: '678901234', type: 'mobile' }];
  for (const d of demandes.slice(0, 20)) comprendre(d, { lexiques: ctx.lexiques, carnet, termes: ctx.termes });
  const debut = performance.now();
  for (const d of demandes) comprendre(d, { lexiques: ctx.lexiques, carnet, termes: ctx.termes });
  const moyenne = (performance.now() - debut) / demandes.length;
  // Avant la préparation des formulations, une demande coûtait plus de 10 ms ; la limite laisse de la marge à une
  // machine lente, et attrape tout retour en arrière
  assert.ok(moyenne < 4, `${moyenne.toFixed(2)} ms par demande`);
});

test('USSD : une banque muette ne fait jamais dépasser le délai du canal ; la personne revient à l\'accueil', async () => {
  // Une banque qui ne répond jamais : seule l'interruption de Mayem la fait lâcher (la minuterie garde le test en vie)
  const muette = (url, init) => new Promise((_, rejeter) => {
    const garde = setTimeout(() => rejeter(new Error('jamais interrompue')), 10_000);
    init.signal.addEventListener('abort', () => { clearTimeout(garde); rejeter(init.signal.reason); });
  });
  const { tour } = monter(muette);
  await tour('*123#', { canal: 'ussd', delai: 1200 });
  const r = await tour('1', { canal: 'ussd', delai: 1200 });
  assert.ok(r.duree < 1200, `${r.duree} ms pour un délai de 1 200 ms`);
  assert.match(r.response.text, /\n1\. /, 'le menu de la banque, pour réessayer');
  assert.equal(r.transaction.id, null, 'rien n\'est fait');
});

test('une lecture n\'est faite qu\'une fois par tour : le compte sert au titulaire et au solde', async () => {
  const { tour } = monter();
  for (const texte of ['Quel est mon solde ?', 'Envoie 5 000 à Pierre', 'oui']) {
    const r = await tour(texte);
    const lectures = r.appels.filter((a) => a.methode === 'GET').map((a) => a.chemin);
    assert.equal(new Set(lectures).size, lectures.length, `« ${texte} » : ${lectures.join(', ')}`);
  }
});

test('une banque saturée un instant (503) est réessayée une fois : le solde est donné', async () => {
  let refus = 0;
  const { tour } = monter((url, init, suite) => (/accounts\/\d+$/.test(String(url)) && !refus++ ? new Response('{}', { status: 503 }) : suite(url, init)));
  const r = await tour('Quel est mon solde ?');
  assert.equal(refus, 2, 'refusée une fois, puis lue');
  assert.match(r.response.text, /85 000 FCFA/);
});

test('une liste de contacts qui tarde ne retarde ni le solde demandé, ni celui choisi au menu USSD', async () => {
  // La banque répond vite, sauf pour la liste des contacts, qui ne vient jamais à temps (près de 10 s au bac à sable)
  const lente = (url, init, suite) => (!/beneficiaries/.test(String(url)) ? suite(url, init) : new Promise((_, rejeter) => {
    const garde = setTimeout(() => rejeter(new Error('jamais interrompue')), 10_000);
    init.signal.addEventListener('abort', () => { clearTimeout(garde); rejeter(init.signal.reason); });
  }));
  const { tour } = monter(lente);
  const ecrit = await tour('Quel est mon solde ?', { delai: 1500 });
  // Sans attendre les contacts, bien avant la limite du tour (1 100 ms), où une attente aurait fini par lâcher
  assert.ok(ecrit.duree < 600, `${ecrit.duree} ms : le solde a attendu les contacts`);
  assert.match(ecrit.response.text, /85 000 FCFA/);
  await tour('*123#', { canal: 'ussd', delai: 1500 });
  const menu = await tour('1', { canal: 'ussd', delai: 1500 });
  assert.ok(menu.duree < 600, `${menu.duree} ms : le solde du menu a attendu les contacts`);
  assert.match(menu.response.text, /85 000 FCFA/);
});
