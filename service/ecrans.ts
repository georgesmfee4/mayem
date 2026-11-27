// Les écrans d'une application bancaire à traduire (mobile, web) : la passerelle envoie les textes français d'un
// écran, un par clé, et l'application s'affiche avec ce qu'on lui rend. Mayem reconnaît chaque texte à son français,
// jamais à la clé de l'application : une traduction validée pour un écran sert à toute application qui dit la même
// chose. Ordre : traduction d'écran signée des locuteurs (même texte, paraphrase vérifiée ou même sens, et qui tient
// dans la place), terme validé du glossaire pour un libellé qui en est un, phrase validée du pack (chiffres vérifiés
// par le moteur), modèle validé aux mêmes emplacements ({name}, {amount}…), que l'application remplit
// elle-même. Sinon le français. Toutes les clés sont rendues ; une traduction qui perd un emplacement ou dépasse la
// place du texte (max_chars) cède au français.

import { normaliser, traduire } from '../core/moteur.ts';
import { forme } from '../core/sens.ts';
import { traduireTerme } from '../core/termes.ts';
import type { Pack } from '../core/types.ts';

export interface TexteEcran { text: string; context?: string; max_chars?: number | null }
// Traduction d'un texte d'écran, signée de deux noms (finale/ecrans.csv), sans les noms
export interface TraductionEcran { fr: string; cible: string }
// Comment reconnaître un écran qui attend encore la confirmation (service/ecrans-fr.json)
export interface Reperes { confirmer: string[]; avant_confirmation: Record<string, string> }
export interface Sources { pack: Pack | null; ecrans?: TraductionEcran[]; reperes?: Reperes }
export interface Bilan { traduits: number; total: number }

// Forme de comparaison : sans majuscules ni accents, espaces réduits, ponctuation finale ôtée
const comparable = (texte: string) => normaliser(texte).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[\s.!?:;,]+$/, '');

// Même règle que la passerelle : noms en minuscules, sans doublon, triés
const emplacements = (texte: string) => [...new Set(texte.match(/\{[a-z_]+\}/g) || [])].sort().join(',');

const modelesParPack = new WeakMap<Pack, Map<string, string>>();
function modeles(pack: Pack): Map<string, string> {
  let table = modelesParPack.get(pack);
  if (!table) {
    // Une paraphrase vérifiée (« Bonjour {name} » pour « Bonjour, {name} ») mène à la même traduction validée
    table = new Map(pack.phrases.filter((p) => p.valide && p.cible && /\{\w+\}/.test(p.fr))
      .flatMap((p) => [p.fr, ...(p.variantes || [])].filter((fr) => /\{\w+\}/.test(fr)).map((fr): [string, string] => [comparable(fr), p.cible!])));
    modelesParPack.set(pack, table);
  }
  return table;
}

// Le texte de l'écran est mot pour mot une phrase validée ou l'une de ses paraphrases vérifiées : rien à deviner,
// même pour un libellé d'un mot (« Mes opérations », « Effectuée »), que le sens reconnu laisse de côté
const exactsParPack = new WeakMap<Pack, Map<string, string>>();
function exacts(pack: Pack): Map<string, string> {
  let table = exactsParPack.get(pack);
  if (!table) {
    table = new Map();
    for (const p of pack.phrases.filter((q) => q.valide && q.cible && !/\{\w+\}/.test(q.fr))) {
      for (const fr of [p.fr, ...(p.variantes || [])]) if (!table.has(comparable(fr))) table.set(comparable(fr), p.cible!);
    }
    exactsParPack.set(pack, table);
  }
  return table;
}

// Traductions d'écran signées, retrouvées de trois façons : le même texte ; une paraphrase vérifiée du pack d'un
// texte traduit (« Mes opérations » et « Historique des opérations », s'ils sont paraphrases de la même phrase) ;
// le même sens reconnu (mêmes mots porteurs, mêmes traits de négation, temps, personne, argent et valeurs), et
// seulement si ce sens ne mène qu'à une traduction
interface IndexEcrans { texte: Map<string, string[]>; sens: Map<string, string | null> }
const sensDe = (texte: string) => { const f = forme(texte.replace(/\{(\w+?)(?:_\d+)?\}/g, '{$1}')); return f.mots.length < 2 ? '' : `${f.mots.join(' ')}#${f.traits}`; };

const indexParEcrans = new WeakMap<TraductionEcran[], IndexEcrans>();
function indexEcrans(ecrans: TraductionEcran[]): IndexEcrans {
  let index = indexParEcrans.get(ecrans);
  if (!index) {
    index = { texte: new Map(), sens: new Map() };
    for (const e of ecrans) {
      index.texte.set(comparable(e.fr), [...(index.texte.get(comparable(e.fr)) || []), e.cible]);
      const sens = sensDe(e.fr);
      if (sens) index.sens.set(sens, index.sens.has(sens) && index.sens.get(sens) !== e.cible ? null : e.cible);
    }
    indexParEcrans.set(ecrans, index);
  }
  return index;
}

// Texte -> les autres façons de le dire que le pack donne (la phrase validée et ses paraphrases vérifiées)
const famillesParPack = new WeakMap<Pack, Map<string, string[]>>();
function familles(pack: Pack): Map<string, string[]> {
  let table = famillesParPack.get(pack);
  if (!table) {
    table = new Map();
    for (const p of pack.phrases.filter((q) => q.valide && q.cible)) {
      const membres = [p.fr, ...(p.variantes || [])].map(comparable);
      for (const m of membres) table.set(m, [...(table.get(m) || []), ...membres]);
    }
    famillesParPack.set(pack, table);
  }
  return table;
}

function traductionsEcran(texte: string, ecrans: TraductionEcran[], pack: Pack | null): string[] {
  const index = indexEcrans(ecrans);
  const memeTexte = index.texte.get(comparable(texte)) || [];
  const parFamille = pack ? (familles(pack).get(comparable(texte)) || []).flatMap((m) => index.texte.get(m) || []) : [];
  const sens = sensDe(texte);
  const parSens = sens && index.sens.get(sens) ? [index.sens.get(sens)!] : [];
  return [...new Set([...memeTexte, ...parFamille, ...parSens])];
}

function candidates(texte: string, { pack, ecrans = [] }: Sources): string[] {
  const propres = traductionsEcran(texte, ecrans, pack);
  if (!pack) return propres;
  if (/\{\w+\}/.test(texte)) return [...propres, modeles(pack).get(comparable(texte)) || ''].filter(Boolean);
  // Un libellé qui est exactement un terme du glossaire prend ce terme : le glossaire fait référence pour la
  // terminologie (« Total à débiter » : le terme validé, pas une phrase qui le dit autrement)
  const terme = traduireTerme(texte, pack);
  const exact = exacts(pack).get(comparable(texte));
  const resultat = traduire(texte, pack);
  return [...propres, ...(terme ? [terme.traduction] : []), ...(exact ? [exact] : []),
    ...(resultat && resultat.statut === 'ok' && resultat.sortie ? [resultat.sortie] : [])];
}

// Un écran qui porte un bouton de confirmation n'a encore rien retiré : « Total débité » s'y lit « Total à débiter »
function avantConfirmation(textes: Record<string, TexteEcran>, reperes?: Reperes): boolean {
  if (!reperes) return false;
  const confirmer = new Set(reperes.confirmer.map(comparable));
  return Object.values(textes).some((e) => confirmer.has(comparable(e?.text || '')));
}

export function traduireEcran(textes: Record<string, TexteEcran>, sources: Sources): { strings: Record<string, string>; bilan: Bilan } {
  const strings: Record<string, string> = {};
  const bilan = { traduits: 0, total: 0 };
  const avant = avantConfirmation(textes || {}, sources.reperes);
  for (const [cle, entree] of Object.entries(textes || {})) {
    const original = typeof entree?.text === 'string' ? entree.text : '';
    const francais = (avant && sources.reperes?.avant_confirmation[comparable(original)]) || original;
    bilan.total++;
    const tient = (cible: string) => emplacements(cible) === emplacements(francais) && (!entree.max_chars || [...cible].length <= entree.max_chars);
    const cible = francais.trim() && sources.pack ? candidates(francais, sources).find(tient) : undefined;
    strings[cle] = cible || francais;
    if (cible) bilan.traduits++;
  }
  return { strings, bilan };
}
