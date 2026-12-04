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

// Une voix validée : le morceau, son texte au moment de l'enregistrement, et son fichier (packs/<langue>/voix/)
export interface Enregistrement { fichier: string; texte: string; audio: string }
// Ce que joue le serveur vocal : un enregistrement servi par l'adresse de Mayem, ou une valeur lue par la synthèse
export type PieceAudio = { url: string } | { say: string };
// Au plus vingt morceaux par réponse (contrat du serveur vocal) ; au-delà, le texte est lu tel quel
const PIECES_MAX = 20;

// Les valeurs d'une réponse remplie, retrouvées à la place de ses cases ; null si le texte n'est pas ce modèle
export function valeursDe(modele: string, texte: string): string[] | null {
  const echapper = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const trouve = new RegExp(`^${modele.split(/\{\w+\}/).map(echapper).join('(.+?)')}$`, 's').exec(texte);
  return trouve ? trouve.slice(1) : null;
}

// Une réponse dite au téléphone dans la langue nationale, en morceaux à jouer : chaque morceau validé par sa voix,
// chaque valeur lue telle quelle. Si un seul morceau n'a pas sa voix validée (au même texte), ou si une ligne est restée
// en français, rien n'est joué : le texte entier est lu, jamais un mélange.
export function audioDe(rendus: { ref: string; texte: string; traduit: boolean }[], modele: (ref: string) => string | null,
  voix: Map<string, Enregistrement>, origine: string): PieceAudio[] | null {
  const sortie: PieceAudio[] = [];
  for (const rendu of rendus) {
    const gabarit = rendu.traduit ? modele(rendu.ref) : null;
    const valeurs = gabarit ? valeursDe(gabarit, rendu.texte) : null;
    if (!gabarit || !valeurs) return null;
    let n = 0;
    for (const p of pieces(gabarit)) {
      if ('case' in p) {
        const valeur = valeurs.shift()?.trim();
        if (valeur) sortie.push({ say: valeur });
        continue;
      }
      const enregistrement = voix.get(`${rendu.ref}-${++n}`);
      if (!enregistrement || enregistrement.texte !== p.texte) return null;
      sortie.push({ url: `${origine}/voix/${encodeURIComponent(enregistrement.audio)}` });
    }
  }
  return sortie.length && sortie.length <= PIECES_MAX ? sortie : null;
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
