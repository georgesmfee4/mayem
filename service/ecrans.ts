// Les écrans d'une application bancaire à traduire (mobile, web) : la passerelle envoie les textes français d'un
// écran, un par clé, et l'application s'affiche avec ce qu'on lui rend. Chaque texte n'est remplacé que par une
// traduction validée : une phrase du pack (chiffres vérifiés par le moteur), ou un modèle validé aux mêmes
// emplacements ({name}, {amount}…), que l'application remplit elle-même. Sinon il reste en français. Toutes les clés
// sont rendues. Une traduction qui perd un emplacement ou dépasse la place du texte (max_chars) cède au français.

import { normaliser, traduire } from '../core/moteur.ts';
import type { Pack } from '../core/types.ts';

export interface TexteEcran { text: string; context?: string; max_chars?: number | null }
export interface Bilan { traduits: number; total: number }

// Même règle que la passerelle : noms en minuscules, sans doublon, triés
const emplacements = (texte: string) => [...new Set(texte.match(/\{[a-z_]+\}/g) || [])].sort().join(',');

const modelesParPack = new WeakMap<Pack, Map<string, string>>();
function modeles(pack: Pack): Map<string, string> {
  let table = modelesParPack.get(pack);
  if (!table) {
    table = new Map(pack.phrases.filter((p) => p.valide && p.cible && /\{\w+\}/.test(p.fr)).map((p) => [normaliser(p.fr), p.cible!]));
    modelesParPack.set(pack, table);
  }
  return table;
}

function traduction(texte: string, pack: Pack): string | null {
  if (/\{\w+\}/.test(texte)) return modeles(pack).get(normaliser(texte)) || null;
  const resultat = traduire(texte, pack);
  return resultat && resultat.statut === 'ok' && resultat.sortie ? resultat.sortie : null;
}

export function traduireEcran(textes: Record<string, TexteEcran>, pack: Pack | null): { strings: Record<string, string>; bilan: Bilan } {
  const strings: Record<string, string> = {};
  const bilan = { traduits: 0, total: 0 };
  for (const [cle, entree] of Object.entries(textes || {})) {
    const francais = typeof entree?.text === 'string' ? entree.text : '';
    bilan.total++;
    const cible = pack && francais.trim() ? traduction(francais, pack) : null;
    const tient = cible && emplacements(cible) === emplacements(francais) && (!entree.max_chars || [...cible].length <= entree.max_chars);
    strings[cle] = tient ? cible! : francais;
    if (tient) bilan.traduits++;
  }
  return { strings, bilan };
}
