// Ce que les locuteurs enregistrent pour le téléphone : pour chaque réponse dite au serveur vocal (réponses, libellés
// du menu vocal, explications des termes), la traduction validée que Mayem dit sur ce canal, coupée à ses cases
// (service/voix.ts) ; les réponses sans traduction validée, à faire traduire d'abord ; les valeurs dites dans la langue
// (chiffres, sommes, prénoms de finale/voix.csv), au cas où l'équipe déciderait de ne plus les faire lire par la
// synthèse ; et les formulations signées des demandes, à lire à voix haute pour apprendre plus tard à comprendre la
// parole. Sert au tableur des voix, au studio de voix du site et à l'import des enregistrements.
//   node --experimental-strip-types tools/voix-a-enregistrer.js [--langue bum]  -> JSON

import { pathToFileURL } from 'node:url';
import { contexteDepuis } from '../service/contexte.ts';
import { normaliser } from '../core/comprendre.ts';
import { aEnregistrer } from '../service/voix.ts';
import { donneesDuContexte, lexiqueDesLocuteurs } from './conversation.js';
import { lireCsv } from './csv.js';
import { choisirLangue, dossier } from './langues.js';
import { valeur } from './options.js';
import { existsSync, readFileSync } from 'node:fs';

const lire = (chemin) => lireCsv(readFileSync(chemin, 'utf8'));
// Ce que la machine dit à la place d'une case, en mots de tous les jours, pour guider le lecteur
const CASES = { name: 'le nom', amount: 'le montant', amount_2: 'le second montant', fee: 'les frais', phone: 'le numéro', date: 'la date',
  count: 'le nombre', ref: 'la référence', percent: 'le pourcentage', langue: 'le nom de la langue', word: 'le mot' };
const dit = (nom) => (nom ? CASES[nom] || nom : '');

function consigne(morceau, n, total) {
  if (total === 1 && !morceau.avant && !morceau.apres) return 'Dites la phrase en entier, d\'une voix posée.';
  return [`Morceau ${n} sur ${total}.`, morceau.avant ? `Juste avant, la machine dit ${dit(morceau.avant)}.` : '',
    morceau.apres ? `Juste après, la machine dit ${dit(morceau.apres)} : ne laissez pas retomber la voix.` : ''].filter(Boolean).join(' ');
}

export function voixAEnregistrer(code) {
  const d = donneesDuContexte(code);
  const { reponses } = contexteDepuis(d, null);
  const finale = dossier(code) + 'finale/';
  const dites = [
    ...lire(finale + 'reponses.csv').filter((r) => r.canaux.split(',').includes('voix')).map((r) => ({ ref: r.ref, fr: r.fr, groupe: 'Réponse' })),
    ...lire(finale + 'menus.csv').filter((r) => r.canal === 'voix').map((r) => ({ ref: r.ref, fr: r.fr, groupe: 'Menu vocal' })),
    ...d.explications.map((e) => ({ ref: e.ref, fr: `${e.explication_fr} ${e.exemple}`.trim(), groupe: `Explication : ${e.terme}` })),
  ];
  const phrases = dites.map((p) => {
    const modele = reponses.modele(p.ref, code, 'voix');
    const morceaux = modele ? aEnregistrer(p.ref, modele) : [];
    return { ...p, modele, morceaux: morceaux.map((m, i) => ({ ...m, avant_dit: dit(m.avant), apres_dit: dit(m.apres), consigne: consigne(m, i + 1, morceaux.length) })) };
  });
  const valeurs = existsSync(finale + 'voix.csv')
    ? lire(finale + 'voix.csv').filter((l) => !l.reprise && l.texte).map((l) => ({ fichier: l.ref, groupe: l.groupe, texte: l.texte, consigne: l.consigne }))
    : [];
  // Une phrase d'un test à l'aveugle n'est jamais lue pour l'apprentissage, même si les locuteurs l'ont aussi écrite
  const aLAveugle = new Set(['test-recu.csv', 'test-recu-2.csv'].filter((f) => existsSync(finale + f))
    .flatMap((f) => lire(finale + f).map((l) => normaliser(l.texte))));
  const formulations = (lexiqueDesLocuteurs(code)?.formulations || []).filter((f) => !aLAveugle.has(normaliser(f.texte)))
    .map((f, i) => ({ fichier: `F${String(i + 1).padStart(4, '0')}`, ...f }));
  return { langue: code, nom: d.nationale.nom, phrases, valeurs, formulations };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.stdout.write(JSON.stringify(voixAEnregistrer(choisirLangue(valeur(process.argv.slice(2), 'langue')))));
}
