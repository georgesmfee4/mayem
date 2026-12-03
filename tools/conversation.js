// Assemble le noyau conversationnel pour une langue : pack validé, tableurs des locuteurs (réponses, menus,
// explications), vocabulaire de compréhension et banque simulée. Sert aux essais, aux scénarios du jury et,
// lancé seul, à converser dans le terminal :
//
//   npm run conversation [-- <langue>] [--canal ussd]     tapez une demande, Mayem répond ; « journal » montre la dernière ligne

import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { normaliser } from '../core/comprendre.ts';
import { motsDe } from '../core/langue-probable.ts';
import { souple } from '../core/langage.ts';
import { termeUtilisable } from '../core/termes.ts';
import { banqueSimulee } from '../service/banque.ts';
import { contexteDepuis } from '../service/contexte.ts';
import { nouvelleSession, traiter } from '../service/conversation.ts';
import { lireCsv } from './csv.js';
import { choisirLangue, dossier, racine } from './langues.js';

const lireJson = (chemin) => JSON.parse(readFileSync(chemin, 'utf8'));
const lire = (chemin) => lireCsv(readFileSync(chemin, 'utf8'));

// Le vocabulaire français, avec le nom de la langue nationale à la place de {langue}
export function lexiqueFrancais(nom) {
  const brut = readFileSync(racine + 'service/lexique-fr.json', 'utf8').replaceAll('{langue}', nom.toLowerCase());
  const { _lisez_moi, ...lexique } = JSON.parse(brut);
  return lexique;
}

// Premier vocabulaire de la langue nationale : un mot-clé français fort qui est aussi un terme validé du glossaire
// prête son poids à la traduction de ce terme (« solde » -> sa traduction validée). Les formulations
// recueillies auprès des locuteurs (tableur « Comment les gens demandent ») viendront s'y ajouter.
export function lexiqueDuGlossaire(francais, pack) {
  const termes = new Map();
  for (const t of pack.glossaire.filter(termeUtilisable)) {
    for (const forme of t.terme.split('/')) termes.set(souple(forme.trim()), t.cible.split('/')[0].trim());
  }
  const intentions = {};
  for (const [intention, mots] of Object.entries(francais.intentions)) {
    for (const [mot, poids] of Object.entries(mots)) {
      const cible = poids >= 3 && termes.get(souple(mot));
      if (cible && normaliser(cible).length >= 3) (intentions[intention] ||= {})[normaliser(cible)] = poids;
    }
  }
  // Ce qu'une correction veut changer, dit avec le terme validé (« montant », « bénéficiaire »)
  const champs = Object.fromEntries(Object.entries(francais.champs || {}).map(([mot, champ]) => [termes.get(souple(mot)), champ])
    .filter(([cible]) => cible && normaliser(cible).length >= 3).map(([cible, champ]) => [normaliser(cible), champ]));
  return { intentions, champs, secondaires: [], periodes: {}, factures: {}, langues: {}, devises: [], multiplicateurs: {} };
}

const deuxNoms = (a, b) => Boolean(a && b && a.trim() && b.trim() && a.trim().toLowerCase() !== b.trim().toLowerCase());

// Ce que les locuteurs ont apporté pour comprendre la langue nationale (tableur des demandes), lu seulement quand
// les lignes portent deux noms différents. provisoire : toutes les lignes, pour mesurer, jamais pour la démonstration.
export function lexiqueDesLocuteurs(code, { provisoire = false } = {}) {
  const finale = dossier(code) + 'finale/';
  if (!existsSync(finale + 'comprendre.json') || !existsSync(finale + 'formulations.csv')) return null;
  const retenues = (nom) => (existsSync(finale + nom) ? lire(finale + nom) : []).filter((l) => provisoire || deuxNoms(l.ecrit_par, l.verifie_par));
  const { mots: sensDialogue, ignorer = {}, _lisez_moi, sources, ...marques } = lireJson(finale + 'comprendre.json');
  // Le vocabulaire des scénarios du jury dit lui-même l'intention de ses mots qui en portent une
  const vocabulaire = existsSync(finale + 'vocabulaire.csv') ? lire(finale + 'vocabulaire.csv') : [];
  const sens = { ...sensDialogue, ...Object.fromEntries(vocabulaire.filter((l) => l.intention).map((l) => [l.ref, l.intention])) };
  // Une demande qui mêle deux intentions (comprendre.json, « ignorer ») ne sert pas de modèle
  const formulations = retenues('formulations.csv').filter((l) => !ignorer[l.ref]).map(({ ref, intention, texte }) => ({ ref, intention, texte }));
  if (!formulations.length) return null;
  const intentions = {};
  for (const { ref, texte } of retenues('mots.csv')) {
    const mot = normaliser(texte.replace(/…/g, ' '));
    if (sens[ref] && mot.length >= 2) (intentions[sens[ref]] ||= {})[mot] = 3;
  }
  return { intentions, secondaires: ['oui', 'non', 'terminer', 'repeter'], devises: [], multiplicateurs: {}, ...marques, formulations };
}

// « solde » se reconnaît aussi sous sa traduction validée (« c'est quoi, be frais ? ») : formes ajoutées au terme
function avecTermeNational(terme, pack) {
  const traductions = pack.glossaire.filter(termeUtilisable)
    .filter((t) => t.terme.split('/').some((f) => terme.split('/').some((g) => souple(f.trim()) === souple(g.trim()))))
    .flatMap((t) => t.cible.split('/').map((c) => c.trim()));
  return [terme, ...new Set(traductions)].join(' / ');
}

// Explications des termes dans la langue nationale, signées de deux noms et non écartées à la relecture
export function explicationsValidees(code) {
  const finale = dossier(code) + 'finale/';
  if (!existsSync(finale + 'explications-recues.csv')) return new Map();
  const ecartees = new Set(existsSync(finale + 'exclusions.csv') ? lire(finale + 'exclusions.csv').map((l) => l.ref) : []);
  return new Map(lire(finale + 'explications-recues.csv')
    .filter((l) => deuxNoms(l.traduit_par, l.relu_par) && !ecartees.has(l.ref) && l.explication)
    .map((l) => [l.ref, l.explication]));
}

// Versions par canal (USSD, SMS, voix) signées de deux noms
export function variantesValidees(code) {
  const chemin = dossier(code) + 'finale/variantes.csv';
  return existsSync(chemin) ? lire(chemin).filter((v) => deuxNoms(v.traduit_par, v.relu_par)).map(({ ref, canal, cible }) => ({ ref, canal, cible })) : [];
}

// La phrase qui demande de confirmer (RF033) dit, dans sa traduction validée, quels mots répondre : le premier mot
// entre guillemets confirme, le second annule. Ce que Mayem demande de dire, il doit le comprendre.
export function lexiqueDeLaConsigne(pack, modeles) {
  const francais = modeles.find((m) => m.ref === 'RF033')?.fr;
  const phrase = francais && pack.phrases.find((p) => p.valide && p.cible && normaliser(p.fr) === normaliser(francais));
  const cites = phrase ? [...phrase.cible.matchAll(/"([^"]+)"|«\s*([^»]+?)\s*»|“([^”]+)”/g)].map((m) => normaliser(m[1] || m[2] || m[3])) : [];
  if (cites.length !== 2 || cites.some((mot) => mot.length < 2)) return null;
  const [oui, annuler] = cites;
  return { intentions: { oui: { [oui]: 3 }, annuler: { [annuler]: 3 } }, secondaires: ['oui'], periodes: {}, factures: {}, langues: {}, devises: [], multiplicateurs: {} };
}

// Traductions et termes validés de la langue nationale, sans les gloses entre parenthèses ni les cases
const textesValides = (pack) => [...pack.phrases.filter((p) => p.valide && p.cible).map((p) => p.cible), ...pack.glossaire.filter(termeUtilisable).map((t) => t.cible)]
  .map((t) => String(t).replace(/\([^)]*\)/g, ' ').replace(/\{\w+\}/g, ' '));

// Mots de chaque langue, pour reconnaître celle d'une demande quand le canal ne la dit pas. Français : phrases du
// pack, modèles de réponse, lexique, termes. Langue nationale : traductions validées (sans les gloses entre
// parenthèses ni les cases), glossaire, et ce que les locuteurs ont signé de deux noms.
export function vocabulaires(code, pack, francais, locuteurs, modeles) {
  const mots = (textes) => new Set(textes.flatMap((t) => motsDe(String(t).replace(/\([^)]*\)/g, ' ').replace(/\{\w+\}/g, ' '))));
  const cles = (objet) => Object.keys(objet || {});
  const fr = mots([...pack.phrases.flatMap((p) => [p.fr, ...(p.variantes || [])]), ...modeles.map((m) => m.fr), ...pack.glossaire.map((t) => t.terme),
    ...Object.values(francais.intentions).flatMap(cles), ...cles(francais.periodes), ...cles(francais.factures), ...cles(francais.langues)]);
  const nationale = mots([...pack.phrases.filter((p) => p.valide && p.cible).map((p) => p.cible), ...pack.glossaire.filter(termeUtilisable).map((t) => t.cible),
    ...(locuteurs ? [...locuteurs.formulations.map((f) => f.texte), ...Object.values(locuteurs.intentions).flatMap(cles),
      ...(locuteurs.negations || []), ...(locuteurs.ecartent || []), ...cles(locuteurs.periodes), ...cles(locuteurs.factures), ...cles(locuteurs.langues)] : [])]);
  return new Map([['fr', fr], [code, nationale]]);
}

// Tout ce que le noyau lit dans le dépôt pour une langue, prêt à être embarqué (service/contexte.ts l'assemble).
// pack : pour un hébergement, sa version publique (tools/public.js), sans aucun nom de traducteur.
export function donneesDuContexte(code = choisirLangue(), { provisoire = false, pack = lireJson(dossier(code) + 'pack.json') } = {}) {
  const finale = dossier(code) + 'finale/';
  const modeles = [...lire(finale + 'reponses.csv'), ...lire(finale + 'menus.csv')].map(({ ref, fr }) => ({ ref, fr }));
  const explications = lire(finale + 'termes.csv').map(({ ref, terme, explication_fr, exemple }) => ({ ref, terme, explication_fr, exemple }));
  const francais = lexiqueFrancais(pack.nom);
  const locuteurs = lexiqueDesLocuteurs(code, { provisoire });
  // Les textes validés de la langue disent quels mots sont courants : ils pèsent peu dans la comparaison des demandes
  // Les demandes mêlent souvent les deux langues : un mot courant en français (« c'est », « le ») ne dit pas plus
  // dans une phrase de la langue nationale, donc les phrases françaises du pack comptent aussi
  if (locuteurs) locuteurs.textes = [...textesValides(pack), ...pack.phrases.map((p) => p.fr), ...modeles.map((m) => m.fr)];
  return {
    pack,
    modeles,
    explications,
    variantes: variantesValidees(code),
    fixes: [...explicationsValidees(code)],
    lexiques: [francais, lexiqueDuGlossaire(francais, pack), locuteurs, lexiqueDeLaConsigne(pack, modeles)].filter(Boolean),
    termes: explications.map(({ ref, terme }) => ({ ref, terme: avecTermeNational(terme, pack) })),
    nationale: { code, nom: pack.nom },
    typesFacture: [{ type: 'electricite', ref: 'U14' }, { type: 'eau', ref: 'U15' }],
    vocabulaires: [...vocabulaires(code, pack, francais, locuteurs, modeles)].map(([langue, mots]) => [langue, [...mots]]),
    gsm7: existsSync(finale + 'gsm7.csv') ? lire(finale + 'gsm7.csv').filter((l) => deuxNoms(l.decide_par, l.verifie_par)).map((l) => [l.lettre, l.ecriture]) : [],
    gsm7Gardes: existsSync(finale + 'gsm7-gardes.csv') ? lire(finale + 'gsm7-gardes.csv').map((l) => l.texte) : [],
    // Textes d'écrans d'application traduits par les locuteurs, signés de deux noms ; les noms ne partent pas
    ecrans: existsSync(finale + 'ecrans.csv') ? lire(finale + 'ecrans.csv').filter((l) => deuxNoms(l.ecrit_par, l.verifie_par)).map(({ fr, cible }) => ({ fr, cible })) : [],
    reperes: lireJson(racine + 'service/ecrans-fr.json'),
    voix: voixValidees(code),
  };
}

// Voix des locuteurs pour le téléphone (finale/voix-recues.csv) : signées de trois noms différents, fichier présent.
// Seuls le morceau, son texte et son fichier partent ; jamais les noms
export function voixValidees(code) {
  const chemin = dossier(code) + 'finale/voix-recues.csv';
  if (!existsSync(chemin)) return [];
  const troisNoms = (...noms) => noms.every((n) => n?.trim()) && new Set(noms.map((n) => n.trim().toLowerCase())).size === 3;
  return lire(chemin).filter((l) => troisNoms(l.enregistre_par, l.ecoute_par, l.ecoute_par_2) && existsSync(dossier(code) + 'voix/' + l.audio))
    .map(({ fichier, texte, audio }) => ({ fichier, texte, audio }));
}

export function chargerContexte(code = choisirLangue(), banque = banqueSimulee(lireJson(racine + 'service/banque-essai.json')), { provisoire = false } = {}) {
  return contexteDepuis(donneesDuContexte(code, { provisoire }), banque);
}

async function converser() {
  const arguments_ = process.argv.slice(2);
  const canal = arguments_.includes('--canal') ? arguments_[arguments_.indexOf('--canal') + 1] : 'terminal';
  const code = choisirLangue(arguments_.find((a, i) => !a.startsWith('--') && arguments_[i - 1] !== '--canal'));
  const ctx = chargerContexte(code);
  const session = nouvelleSession('terminal', canal, 'fr');
  let derniere = null;
  console.log(`Mayem, banque simulée. Langue nationale : ${ctx.nationale.nom}. Tapez une demande (« journal » pour la dernière ligne, Ctrl+C pour quitter).`);
  const ligne = createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });
  ligne.prompt();
  for await (const texte of ligne) {
    if (texte.trim() === 'journal') console.log(JSON.stringify(derniere, null, 2));
    else if (texte.trim()) {
      const tour = await traiter(ctx, session, texte);
      derniere = tour.journal;
      console.log(tour.texte.split('\n').map((l) => '  ' + l).join('\n'));
      console.log(`  [${tour.journal.intention} · ${tour.journal.statut}${tour.journal.empreinte ? ' · ' + tour.journal.empreinte : ''} · ${tour.journal.temps_ms} ms]`);
    }
    ligne.prompt();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) converser();
