// Ce qu'une personne a appris à Mayem pour elle seule : un mot que le vocabulaire validé ne connaît pas, et
// l'intention qu'elle lui donne (« ntanya » -> solde). Rien n'est partagé avec les autres personnes, et un mot déjà
// connu du vocabulaire validé ne s'apprend jamais : une habitude ajoute un mot, elle ne change le sens d'aucun.
// Pur : des mots et des lexiques en entrée, un lexique en sortie.

import { normaliser, type Contact, type Lexique } from './comprendre.ts';

export interface Habitude { mot: string; intention: string }

// Au-delà, les plus anciennes tombent
export const HABITUDES_MAX = 30;
// Mots appris en une fois : une phrase entière inconnue n'est pas un mot, c'est une autre demande
export const MOTS_PAR_FOIS = 3;
// Le poids d'une formulation retrouvée mot pour mot : la personne a dit elle-même ce que le mot veut dire
const POIDS = 6;

const motsDuTexte = (texte: string) => normaliser(texte).split(' ').filter((m) => m.length > 1 && /^[a-z']+$/.test(m));

const connusParLexiques = new WeakMap<Lexique[], Set<string>>();
function motsConnus(lexiques: Lexique[]): Set<string> {
  let connus = connusParLexiques.get(lexiques);
  if (!connus) {
    const textes = lexiques.flatMap((l) => [
      ...(l.formulations || []).map((f) => f.texte), ...(l.textes || []),
      ...Object.values(l.intentions).flatMap(Object.keys), ...Object.keys(l.langues), ...Object.keys(l.periodes),
      ...Object.keys(l.factures), ...l.devises, ...Object.keys(l.multiplicateurs), ...(l.liaisons || []), ...(l.ecartent || []),
    ]);
    connus = new Set(textes.flatMap(motsDuTexte));
    connusParLexiques.set(lexiques, connus);
  }
  return connus;
}

// Les mots de la demande qu'aucun vocabulaire validé ne connaît, hors noms et surnoms du carnet et hors chiffres
export function motsInconnus(texte: string, lexiques: Lexique[], carnet: Contact[] = []): string[] {
  const connus = motsConnus(lexiques);
  const noms = new Set(carnet.flatMap((c) => [c.nom, ...c.alias]).flatMap(motsDuTexte));
  return [...new Set(motsDuTexte(texte))].filter((m) => !connus.has(m) && !noms.has(m));
}

// Ajoute des mots appris : un mot déjà appris prend sa nouvelle intention
export function apprendre(habitudes: Habitude[], mots: string[], intention: string): Habitude[] {
  const nouvelles = mots.slice(0, MOTS_PAR_FOIS).map((mot) => ({ mot, intention }));
  return [...habitudes.filter((h) => !mots.includes(h.mot)), ...nouvelles].slice(-HABITUDES_MAX);
}

// Le lexique d'une personne, à ajouter après les lexiques validés
export function lexiqueDesHabitudes(habitudes: Habitude[]): Lexique {
  const intentions: Record<string, Record<string, number>> = {};
  for (const h of habitudes) (intentions[h.intention] ??= {})[h.mot] = POIDS;
  return { intentions, secondaires: [], periodes: {}, factures: {}, langues: {}, devises: [], multiplicateurs: {} };
}
