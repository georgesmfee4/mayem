// Enregistrements à faire par les locuteurs pour le serveur vocal, langue par langue : ce que Mayem dit au téléphone,
// coupé à ses cases (tools/voix-a-enregistrer.js), puis les valeurs dites dans la langue (chiffres, sommes, prénoms de
// finale/voix.csv). Le studio de voix du site les embarque ; le tableur des voix (kit_finale.py --voix) fait signer
// les écoutes ; l'import ne garde que ce qui est encore dit. Rien d'autre que le corpus validé.
//
//   node --experimental-strip-types tools/voix.js SORTIE.json      liste de chaque langue qui en a une

import { existsSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dossier, langues } from './langues.js';
import { voixAEnregistrer } from './voix-a-enregistrer.js';

export function listeVoix(code) {
  const { nom, phrases, valeurs } = voixAEnregistrer(code);
  return {
    langue: code,
    nom,
    phrases: [
      ...phrases.flatMap((p) => p.morceaux.map((m) => ({ ref: m.fichier, groupe: p.groupe, texte: m.texte, fr: p.fr, consigne: m.consigne }))),
      ...valeurs.map((v) => ({ ref: v.fichier, groupe: v.groupe, texte: v.texte, fr: '', consigne: v.consigne })),
    ],
  };
}

export const listesVoix = () => langues().filter((code) => existsSync(dossier(code) + 'finale/reponses.csv')).map(listeVoix);

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const sortie = process.argv[2];
  if (!sortie) { console.error('Usage : node tools/voix.js SORTIE.json'); process.exit(1); }
  const listes = listesVoix();
  writeFileSync(sortie, JSON.stringify(listes, null, 1));
  for (const l of listes) console.log(`${l.nom} : ${l.phrases.length} enregistrements`);
}
