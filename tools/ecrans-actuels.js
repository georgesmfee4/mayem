// Ce que Mayem affiche aujourd'hui pour chaque texte d'une liste d'écrans d'application (profiles/<x>-ecrans.csv) :
// la traduction validée retenue par service/ecrans.ts, ou rien. Sert à pré-remplir le tableur des locuteurs.
//   node --experimental-strip-types tools/ecrans-actuels.js profiles/safinum-ecrans.csv [--langue bum]  -> JSON

import { readFileSync } from 'node:fs';
import { traduireEcran } from '../service/ecrans.ts';
import { donneesDuContexte } from './conversation.js';
import { choisirLangue, racine } from './langues.js';
import { valeur } from './options.js';

const args = process.argv.slice(2);
const d = donneesDuContexte(choisirLangue(valeur(args, 'langue')));
const [entetes, ...lignes] = readFileSync(racine + args[0], 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map(champs);
const col = Object.fromEntries(entetes.map((e, i) => [e, i]));
// L'écran de relecture se reconnaît à son bouton de confirmation, comme dans l'application
const textes = Object.fromEntries(lignes.map((l) => [l[col.cle], { text: l[col.fr], max_chars: Number(l[col.max]) || null }]));
const { strings } = traduireEcran(textes, { pack: d.pack, ecrans: d.ecrans, reperes: d.reperes });
const rendu = Object.fromEntries(Object.entries(strings).map(([cle, texte]) => [cle, texte === textes[cle].text ? '' : texte]));
process.stdout.write(JSON.stringify(rendu));

function champs(ligne) {
  const sortie = [];
  let courant = '', guillemets = false;
  for (let i = 0; i < ligne.length; i++) {
    const c = ligne[i];
    if (c === '"' && guillemets && ligne[i + 1] === '"') { courant += '"'; i++; } else if (c === '"') guillemets = !guillemets;
    else if (c === ',' && !guillemets) { sortie.push(courant); courant = ''; } else courant += c;
  }
  return [...sortie, courant];
}
