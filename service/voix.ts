// Au téléphone, une réponse validée se dit en morceaux enregistrés par les locuteurs, coupés à ses cases : la valeur
// de chaque case (montant, nom, numéro, date) est lue telle quelle par la synthèse vocale, jamais enregistrée ni
// traduite. Un morceau sans lettre (un point, une virgule) ne s'enregistre pas. Le kit des locuteurs et le serveur
// vocal découpent de la même façon : ce qui est enregistré est exactement ce qui sera joué.

export type Piece = { texte: string } | { case: string };

export function pieces(modele: string): Piece[] {
  const sortie: Piece[] = [];
  // La ponctuation qui suit une case (« {name}. Que voulez-vous… ») appartient à la phrase d'avant, et celle qui
  // l'annonce (« Montant : {amount} ») ne se dit pas ; un point ou un point d'interrogation final reste, pour le ton
  const ajouter = (morceau: string) => {
    const propre = morceau.replace(/^[\s.,;:!?…»)\]]+/u, '').replace(/[\s:,;«(\[]+$/u, '').trim();
    if (/\p{L}/u.test(propre)) sortie.push({ texte: propre });
  };
  let debut = 0;
  for (const m of modele.matchAll(/\{(\w+)\}/g)) {
    ajouter(modele.slice(debut, m.index));
    sortie.push({ case: m[1] });
    debut = m.index! + m[0].length;
  }
  ajouter(modele.slice(debut));
  return sortie;
}

// Les morceaux à enregistrer, dans l'ordre, et le nom de fichier de chacun (« RF001-1 », extension libre)
export function aEnregistrer(ref: string, modele: string): { fichier: string; texte: string; avant: string | null; apres: string | null }[] {
  const liste = pieces(modele);
  const textes = liste.flatMap((p, i) => ('texte' in p ? [{ p, i }] : []));
  const voisine = (i: number) => {
    const p = liste.at(i);
    return p && 'case' in p ? p.case : null;
  };
  return textes.map(({ p, i }, n) => ({
    fichier: `${ref}-${n + 1}`,
    texte: (p as { texte: string }).texte,
    avant: i > 0 ? voisine(i - 1) : null,
    apres: voisine(i + 1),
  }));
}
