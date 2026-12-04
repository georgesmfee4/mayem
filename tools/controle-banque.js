// Contrôle de la banque du service, en lecture seule : chaque appel que Mayem fait pour comprendre et répondre
// (compte, historique, bénéficiaires, frais, facturiers), la réponse brute et ce que Mayem en lit. Rien n'est créé ni
// débité. La clé vient de la variable d'environnement nommée par le profil ; elle n'est jamais affichée.
//   npm run controle:banque -- 2376XXXXXXXX [--profil profiles/x.json]

import { readFileSync } from 'node:fs';
import { banqueApi } from '../service/banque-api.ts';
import { racine } from './langues.js';
import { valeur } from './options.js';

const args = process.argv.slice(2);
const telephone = args.find((a) => /^\+?\d{9,15}$/.test(a));
const profil = JSON.parse(readFileSync(racine + (valeur(args, 'profil') || 'profiles/safinum.json'), 'utf8')).middleware;
const cle = process.env[profil.cle_env] || '';
if (!cle || !telephone) {
  console.error(`Usage : la clé dans la variable ${profil.cle_env}, puis npm run controle:banque -- 2376XXXXXXXX`);
  process.exit(1);
}
const masquer = (texte) => String(texte).split(cle).join('***');
const bruts = [];
// Chaque réponse brute est gardée pour l'afficher à côté de ce que Mayem en a lu
const appeler = async (url, init) => {
  const reponse = await fetch(url, init);
  const texte = await reponse.text();
  bruts.push(`${init?.method || 'GET'} ${String(url).replace(profil.banque.base, '')} -> HTTP ${reponse.status} ${masquer(texte).slice(0, 400)}`);
  return new Response(texte, { status: reponse.status, headers: reponse.headers });
};
const banque = banqueApi({ profil: profil.banque, cle, trace: `controle-${Date.now()}`, telephone, appeler });

const controles = [
  ['Titulaire', async () => (await banque.client()).nom || '(vide : champ du titulaire introuvable)'],
  ['Solde', async () => { const s = await banque.solde(); return Number.isFinite(s) ? `${s} FCFA` : '(illisible : champ du solde introuvable)'; }],
  ['Historique', async () => { const h = await banque.historique(); return `${h.length} opération(s)${h[0] ? ` ; la première : ${JSON.stringify(h[0])}` : ''}`; }],
  ['Bénéficiaires', async () => { const c = await banque.carnet(); return `${c.length} contact(s)${c[0] ? ` ; le premier : ${c[0].nom} ${c[0].telephone}` : ''}`; }],
  ['Frais de 5 000', async () => { const f = await banque.frais(5000, 'mobile'); return Number.isFinite(f) ? `${f} FCFA (attendu : 50)` : '(illisible)'; }],
  ['Facturiers', async () => (await banque.facturiers()).map((f) => `${f.code}${f.type ? ` (${f.type})` : ''}`).join(', ') || '(aucun)'],
];

let problemes = 0;
for (const [nom, controler] of controles) {
  bruts.length = 0;
  let lu;
  try { lu = await controler(); } catch (e) { lu = `ÉCHEC : ${masquer(e.message)}`; problemes++; }
  if (/illisible|introuvable|vide/.test(lu)) problemes++;
  console.log(`\n${nom} : ${lu}`);
  for (const b of bruts) console.log(`  ${b}`);
}
console.log(problemes ? `\n${problemes} contrôle(s) à corriger : envoyez cette sortie (elle ne contient pas la clé).` : '\nTout est lu correctement.');
