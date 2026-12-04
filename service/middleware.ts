// Mayem en couche intermédiaire : une passerelle de canaux (USSD, application, web) lui envoie chaque tour de la
// personne en JSON ; Mayem le comprend avec le noyau, interroge la banque du service (service/banque-api.ts, avec
// l'identifiant du tour) et rend sa réponse, l'intention standard déclarée et l'état de l'opération. Tout ce qui est
// propre au service (adresse de la banque, intentions, états, langues) vient de son profil.
// La conversation est rattachée à l'empreinte du numéro, jamais au numéro en clair : une opération commencée sur un
// canal se poursuit sur un autre. Elle n'est gardée qu'en mémoire, le temps de la session. Sans langue donnée par
// la passerelle, Mayem la reconnaît aux mots de la demande (core/langue-probable.ts), ou la demande au premier appel USSD.

import { comprendre, type Contact } from '../core/comprendre.ts';
import { langueProbable, motsDe } from '../core/langue-probable.ts';
import { banqueApi, type ProfilBanque } from './banque-api.ts';
import { ecranDeChoix, langueChoisie, type Langue } from './choix-langue.ts';
import { carnetInutile, nouvelleSession, traiter, type Contexte, type Session, type Tour, type Transaction } from './conversation.ts';
import { traduireEcran, type TexteEcran } from './ecrans.ts';
import { ajuster, versGsm7 } from './gsm7.ts';
import type { LigneJournal } from './journal.ts';
import type { Rendu } from './reponses.ts';
import { audioDe, type PieceAudio } from './voix.ts';
import { empreinteNumero, numeroValable, type Preferences } from './preferences.ts';

export interface ProfilMiddleware {
  banque: ProfilBanque;
  // Nom de la variable d'environnement qui porte la clé de l'équipe : la clé n'est jamais dans un fichier
  cle_env: string;
  devise: string;
  // Intention du noyau (ou « confirmer », « annuler », « corriger », « question », « inconnue ») -> intention standard
  intentions: Record<string, string>;
  statuts: Record<'aucune' | Transaction['etat'], string>;
  // Code de langue du service -> langue de Mayem
  langues: Record<string, string>;
  // true : sur un canal à l'alphabet limité, les lettres gardent leurs accents (seuls les signes typographiques changent)
  garder_accents?: boolean;
}

interface TourRecu {
  trace_id: string;
  channel: string;
  phone: string;
  language: string | null;
  input?: { type?: string; text?: string | null };
  constraints?: { max_chars?: number; charset?: string; timeout_ms?: number };
}

// Le délai du canal (constraints.timeout_ms ; l'USSD et le serveur vocal attendent peu), moins de quoi composer la
// réponse et la renvoyer : les appels à la banque se partagent le reste, et le canal reçoit toujours une réponse
const DELAI_PAR_DEFAUT: Record<string, number> = { ussd: 3000, ivr: 8000 };
const MARGE_MS = 400;
const echeanceDe = (tour: TourRecu, debut: number) =>
  debut + Math.max(1000, tour.constraints?.timeout_ms || DELAI_PAR_DEFAUT[tour.channel] || 10000) - MARGE_MS;

// decidee : la langue a été donnée, choisie ou reconnue dans cette conversation ; choix : l'écran de choix est affiché ;
// accueil : le menu est affiché, une touche y choisit une ligne ; saisie : les chiffres tapés un par un au téléphone
export interface Etat { session: Session; carnet?: Contact[]; langueRecue?: string | null; decidee: boolean; choix: boolean; accueil: boolean; vu: number; saisie?: string }

// Où la conversation est gardée d'un tour à l'autre : en mémoire ici, dans un stockage durable chez un hébergeur
// dont deux requêtes peuvent arriver sur deux machines (Cloudflare). L'état est écrit à la fin de chaque tour.
export interface Memoire { lire(cle: string): Promise<Etat | undefined>; ecrire(cle: string, etat: Etat): Promise<void> }

const SESSIONS_GARDEES = 2000;
export function memoireLocale(): Memoire {
  const etats = new Map<string, Etat>();
  return {
    lire: async (cle) => etats.get(cle),
    async ecrire(cle, etat) {
      etats.set(cle, etat);
      if (etats.size > SESSIONS_GARDEES) etats.delete(etats.keys().next().value as string);
    },
  };
}

export interface OptionsMiddleware {
  ctx: Contexte;
  profil: ProfilMiddleware;
  cle: string;
  langueParDefaut: string;
  // Langues prises en charge, chacune sous son propre nom (écran de choix)
  langues: Langue[];
  menu: { ref: string; demande: string }[];
  // Menu du serveur vocal : phrases validées qui disent la touche (« Pour connaître votre solde, tapez 1. »)
  menuVoix?: { ref: string; demande: string }[];
  preferences: Preferences;
  etats?: Memoire;
  noter: (ligne: LigneJournal) => void;
  // Clé secrète de l'hébergeur pour l'empreinte des numéros (service/preferences.ts)
  sel?: string;
  appeler?: typeof fetch;
}

const DUREE_SESSION = 5 * 60_000;
const ARGENT = new Set(['transfert', 'credit', 'facture', 'retrait']);
const json = (corps: unknown) => new Response(JSON.stringify(corps), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

function lireTour(brut: string): TourRecu | null {
  try {
    const t = JSON.parse(brut);
    return t && typeof t.trace_id === 'string' && typeof t.phone === 'string' && typeof t.channel === 'string' ? t : null;
  } catch { return null; }
}

function lireEcran(brut: string) {
  try {
    const t = JSON.parse(brut);
    return t && t.type === 'ui_translation' && t.strings && typeof t.strings === 'object' ? t : null;
  } catch { return null; }
}

// L'intention déclarée dit ce que Mayem a fait à ce tour : une question posée, une opération préparée, confirmée,
// annulée ou corrigée, ou la demande elle-même
function cleIntention(t: Tour, operation: string | undefined): string {
  const j = t.journal;
  return (j.intention === 'langue' ? 'langue'
    : j.statut === 'executee' ? 'confirmer'
      : j.statut === 'annulee' ? 'annuler'
        : j.validation.startsWith('corrigée') || j.validation.startsWith('correction') ? 'corriger'
          : j.statut === 'clarification' ? 'question'
            : j.statut === 'en_attente_confirmation' || j.statut === 'refusee' ? operation || j.intention
              : j.intention) || 'inconnue';
}

function parametresDe(p: Record<string, unknown>, devise: string): Record<string, unknown> {
  return {
    ...(typeof p.montant === 'number' ? { amount: p.montant, currency: devise } : {}),
    ...(p.beneficiaire || p.telephone ? { beneficiary: p.beneficiaire || p.telephone } : {}),
    ...(typeof p.frais === 'number' ? { fee: p.frais } : {}),
    ...(typeof p.total === 'number' ? { total: p.total } : {}),
  };
}

const sansPanne = (promesse: Promise<unknown> | undefined) => Promise.resolve(promesse).catch(() => {});

export function creerMiddleware(o: OptionsMiddleware) {
  const memoire = o.etats || memoireLocale();
  const p = o.profil;
  const versService = Object.fromEntries(Object.entries(p.langues).map(([leur, notre]) => [notre, leur]));

  // Le texte tel que le canal peut l'afficher : son alphabet, puis sa longueur
  const ecran = (texte: string, tour: TourRecu, defaut: number) =>
    ajuster(tour.constraints?.charset === 'gsm7' ? versGsm7(texte, p.garder_accents ? new Map() : o.ctx.gsm7, o.ctx.gsm7Gardes) : texte, tour.constraints?.max_chars || defaut);

  // Les réponses rendues derrière chaque corps : au téléphone, elles disent quelles voix jouer (ajouterVoix)
  const dits = new WeakMap<object, Rendu[]>();
  // Corps de réponse au contrat du profil
  const corps = (s: Session, texte: string, cle: string, extra: { fin?: boolean; parametres?: Record<string, unknown>; tx?: Transaction | null; options?: string[]; rendus?: Rendu[] } = {}) => {
    const sortie = {
      response: { text: texte, end_session: extra.fin || false, options: extra.options || [] } as { text: string; end_session: boolean; options: string[]; audio?: PieceAudio[] },
      // Une intention du noyau que le profil ne nomme pas (« dépôt » compris, que le service ne propose pas) reste
      // dans la liste du service : celle de l'inconnue
      interpretation: { intent: p.intentions[cle] || p.intentions.inconnue || cle, parameters: extra.parametres || {}, language: versService[s.langue] || s.langue },
      transaction: extra.tx ? { id: extra.tx.id, status: p.statuts[extra.tx.etat] } : { id: null, status: p.statuts.aucune },
    };
    if (extra.rendus) dits.set(sortie, extra.rendus);
    return sortie;
  };

  // Au téléphone, dans la langue nationale, la réponse se joue avec les voix validées des locuteurs quand chacun de ses
  // morceaux a la sienne ; les valeurs sont lues par la synthèse. Sinon rien n'est joint : le texte est lu tel quel
  function ajouterVoix(reponse: ReturnType<typeof corps>, langue: string, origine: string) {
    const rendus = dits.get(reponse);
    if (!rendus || langue === 'fr' || !o.ctx.voix?.size) return;
    const audio = audioDe(rendus, (ref) => o.ctx.reponses.modele(ref, langue, 'voix'), o.ctx.voix, origine);
    if (audio) reponse.response.audio = audio;
  }

  async function etatDe(tour: TourRecu, cle: string): Promise<Etat> {
    const ancien = await memoire.lire(cle);
    if (ancien && Date.now() - ancien.vu < DUREE_SESSION) return ancien;
    const langue = (await o.preferences.lire(tour.phone)) || o.langueParDefaut;
    const session = { ...nouvelleSession(cle, tour.channel, langue), habitudes: (await o.preferences.lireHabitudes?.(tour.phone)) || [] };
    return { session, decidee: false, choix: false, accueil: false, vu: Date.now() };
  }

  // La langue envoyée par la passerelle vaut quand elle change ; entre-temps, celle que la personne a choisie en parlant
  function langueRecue(etat: Etat, recue: string | null) {
    if (recue === (etat.langueRecue ?? null)) return;
    etat.langueRecue = recue;
    if (recue) { etat.session.langue = p.langues[recue] || 'fr'; etat.decidee = true; }
  }

  // La langue des mots de la demande : au début de la conversation, sans langue donnée par la passerelle, un mot propre
  // à une langue suffit ; ensuite, ou quand la passerelle l'a donnée, il en faut deux, et aucun d'une autre langue
  // (un « oui » glissé ne change rien)
  async function reconnaitre(etat: Etat, ctx: Contexte, texte: string) {
    if (!o.ctx.vocabulaires || !/\p{L}/u.test(texte)) return;
    const carnet = carnetInutile(ctx, etat.session, texte) ? [] : await ctx.banque.carnet().catch(() => []);
    const ignorer = new Set(carnet.flatMap((c) => motsDe(c.nom)));
    const libre = langueProbable(texte, o.ctx.vocabulaires, etat.decidee ? { minimum: 2, sansAutre: true, ignorer } : { ignorer });
    const langue = libre || versNationale(etat, ctx, carnet, texte, ignorer);
    if (langue) { etat.session.langue = langue; etat.decidee = true; }
  }

  // En français (langue donnée par le canal ou déjà choisie), une demande comprise qui porte un mot propre à la langue
  // nationale, et aucun propre au français, fait passer à la langue nationale : l'opération en cours continue. Le
  // retour au français garde la prudence ordinaire, car un « oui » glissé dans la langue nationale est courant.
  function versNationale(etat: Etat, ctx: Contexte, carnet: Contact[], texte: string, ignorer: Set<string>): string | null {
    const nationale = ctx.nationale.code;
    if (etat.session.langue === nationale) return null;
    if (langueProbable(texte, o.ctx.vocabulaires!, { sansAutre: true, ignorer }) !== nationale) return null;
    return comprendre(texte, { lexiques: ctx.lexiques, carnet, termes: ctx.termes }).intention ? nationale : null;
  }

  // Canaux en session avec un menu : l'USSD (écran de 182 signes) et le serveur vocal (texte lu, 400 signes, phrases
  // « pour…, tapez 1 » au lieu d'une liste). Le SMS, sans session, tient en trois segments
  const vocal = (tour: TourRecu) => tour.channel === 'ivr';
  const appel = (tour: TourRecu) => tour.channel === 'ussd' || vocal(tour);
  const canalDe = (tour: TourRecu) => (vocal(tour) ? 'voix' : tour.channel);
  const LONGUEURS: Record<string, number> = { ussd: 182, ivr: 400, sms: 459 };
  const longueur = (tour: TourRecu) => LONGUEURS[tour.channel] || tour.constraints?.max_chars || 2000;
  const menuDe = (tour: TourRecu) => (vocal(tour) ? o.menuVoix || [] : o.menu);

  // L'accueil : les opérations que la banque du service propose, numérotées, rendues aussi comme choix (options).
  // Aucun appel à la banque : l'écran doit venir dans le délai du canal, même quand la banque est lente
  function menu(etat: Etat, ctx: Contexte, tour: TourRecu): { texte: string; options: string[]; rendus: Rendu[] } {
    const langue = etat.session.langue;
    etat.accueil = true;
    const canal = canalDe(tour);
    const rendus = [{ ref: 'RF003' }, ...menuDe(tour)].map((m) => ctx.reponses.rendre({ ref: m.ref }, langue, canal));
    const [accueil, ...lignes] = rendus.map((r) => r.texte);
    if (vocal(tour)) return { texte: [accueil, ...lignes].join('\n'), options: [], rendus };
    return { texte: [accueil, ...lignes.map((t, i) => `${i + 1}. ${t}`)].join('\n'), options: lignes, rendus };
  }

  // Un appel qui commence (USSD, serveur vocal) : le choix de la langue pour un numéro jamais vu sur l'USSD ;
  // l'opération en attente si elle a été commencée sur un autre canal ; sinon le menu
  async function debutAppel(etat: Etat, ctx: Contexte, tour: TourRecu, canalAvant: string) {
    const s = etat.session;
    if (!vocal(tour) && !tour.language && !etat.decidee && !(await o.preferences.lire(tour.phone))) {
      etat.choix = true;
      return corps(s, ecran(ecranDeChoix(ctx.reponses, o.langues, null), tour, 182), 'question');
    }
    // Un nouvel appel après un appel interrompu sur le même canal : nouvelle session, et l'opération laissée en
    // attente est annulée à la banque. Seule une opération commencée sur un autre canal se poursuit ici
    if (s.brouillon && canalAvant === canalDe(tour)) {
      const tx = s.brouillon.transaction;
      Object.assign(s, { attente: null, brouillon: null, candidats: [], essais: 0, derniere: [] });
      etat.carnet = undefined;
      if (tx) await ctx.banque.annuler(tx).catch(() => {});
    }
    if (s.attente) return redire(etat, ctx, tour);
    return versAccueil(etat, ctx, tour, [], 'inconnue', true);
  }

  const enAttente = (s: Session): Transaction | null => (s.brouillon?.transaction ? { id: s.brouillon.transaction, etat: 'attente' } : null);

  // La dernière question, redite telle quelle (appel repris, saisie effacée)
  function redire(etat: Etat, ctx: Contexte, tour: TourRecu) {
    const s = etat.session;
    const rendus = avecConsigne(s, ctx, tour, s.derniere.map((m) => ctx.reponses.rendre(m, s.langue, canalDe(tour))));
    return corps(s, ecran(rendus.map((r) => r.texte).join('\n'), tour, longueur(tour)), 'question', { tx: enAttente(s), rendus });
  }

  // Au téléphone, une question qui attend un montant ou un numéro dit comment le taper, dans la langue de la réponse :
  // tant que la consigne n'a pas de traduction validée, une réponse traduite est dite sans elle, jamais mélangée
  const CONSIGNES: Record<string, string> = { montant: 'RF141', beneficiaire: 'RF142' };
  function avecConsigne(s: Session, ctx: Contexte, tour: TourRecu, rendus: Rendu[]): Rendu[] {
    const ref = vocal(tour) && s.attente ? CONSIGNES[s.attente] : undefined;
    if (!ref || !rendus.length) return rendus;
    const consigne = ctx.reponses.rendre({ ref }, s.langue, canalDe(tour));
    const francais = (r: Rendu) => r.langue === 'fr';
    return rendus.filter((r) => r.langue !== 'faits').every((r) => francais(r) === francais(consigne)) ? [...rendus, consigne] : rendus;
  }

  // Le serveur vocal envoie une touche par tour. Quand Mayem attend un montant ou un numéro, les chiffres s'ajoutent
  // d'un tour à l'autre, chacun redit aussitôt sans appel à la banque : une touche tapée pendant qu'une réponse est en
  // route est perdue par le serveur vocal, et la personne entend ce qui a été reçu. Dièse termine la saisie, étoile
  // l'efface et redemande ; un numéro est complet à ses neuf chiffres (douze avec 237). Ce qui est tapé passe ensuite
  // comme une seule réponse : mêmes questions, mêmes garde-fous, récapitulatif avant tout « oui »
  function clavier(etat: Etat, ctx: Contexte, tour: TourRecu, touche: string): { reponse: ReturnType<typeof corps> } | { texte: string } | null {
    const s = etat.session;
    const saisie = etat.saisie || '';
    etat.saisie = undefined;
    const attendue = vocal(tour) && tour.input?.type === 'dtmf' && (s.attente === 'montant' || s.attente === 'beneficiaire');
    if (!attendue || !/^[\d#*]$/.test(touche)) return null;
    if (touche === '*' || (touche === '#' && !saisie)) return { reponse: redire(etat, ctx, tour) };
    if (touche === '#') return { texte: saisie };
    const suite = saisie + touche;
    if (s.attente === 'beneficiaire' && suite.length === (suite.startsWith('237') ? 12 : 9)) return { texte: suite };
    etat.saisie = suite;
    return { reponse: corps(s, touche, 'question', { tx: enAttente(s) }) };
  }

  // La réponse à l'écran de choix : le numéro ou le nom d'une langue la choisit ; une phrase le referme et sera comprise
  async function choixDeLangue(etat: Etat, ctx: Contexte, tour: TourRecu, texte: string) {
    etat.choix = false;
    const code = langueChoisie(texte, o.langues);
    if (!code) return null;
    etat.decidee = true;
    etat.session.langue = code;
    await o.preferences.ecrire(tour.phone, code);
    return versAccueil(etat, ctx, tour, [], 'langue', true);
  }

  async function comprendreEtRepondre(etat: Etat, ctx: Contexte, tour: TourRecu, texte: string, langueDebut: string) {
    const s = etat.session;
    const enAppel = appel(tour);
    const avant = s.brouillon?.intention;
    const appris = JSON.stringify(s.habitudes || []);
    let t: Tour;
    try {
      t = await traiter(ctx, s, texte);
    } catch {
      // Banque injoignable avant même de comprendre (carnet) : une réponse valide, rien n'est fait, et on le dit
      if (enAppel) return versAccueil(etat, ctx, tour, [ctx.reponses.rendre({ ref: 'RF140' }, s.langue, canalDe(tour))], 'inconnue');
      const panne = ctx.reponses.rendre({ ref: 'RF064' }, s.langue, canalDe(tour));
      return corps(s, ecran(panne.texte, tour, longueur(tour)), 'inconnue', { rendus: [panne] });
    }
    // Après le tour, une opération a pu être exécutée : garder la langue ou un mot appris ne doit jamais faire dire
    // le contraire à la personne
    if (s.langue !== langueDebut) { etat.decidee = true; await sansPanne(o.preferences.ecrire(tour.phone, s.langue)); }
    // Sans numéro, personne à qui rattacher un mot appris : il ne survit pas au tour
    if (!numeroValable(tour.phone)) s.habitudes = [];
    else if (JSON.stringify(s.habitudes || []) !== appris) await sansPanne(o.preferences.ecrireHabitudes?.(tour.phone, s.habitudes || []));
    const j = t.journal;
    const operation = avant || s.brouillon?.intention || (ARGENT.has(j.intention || '') ? j.intention || undefined : undefined);
    const fin = enAppel && (j.statut === 'executee' || j.intention === 'terminer' || (j.statut === 'annulee' && !/sans suite/.test(j.validation)));
    const rendus = vocal(tour) ? avecConsigne(s, ctx, tour, t.rendus) : t.rendus;
    if (rendus !== t.rendus) t = { ...t, rendus, texte: rendus.map((r) => r.texte).join('\n') };
    const reponse = ecran(t.texte, tour, longueur(tour));
    o.noter({ ...j, requete: texte, reponse });
    // En appel, une panne ou une demande sans suite ramène à l'accueil : les opérations de la banque
    if (enAppel && !s.attente && (j.statut === 'erreur' || t.rendus.some((x) => x.ref === 'RF110'))) {
      const garde = j.statut === 'erreur' ? [ctx.reponses.rendre({ ref: 'RF140' }, s.langue, canalDe(tour))] : t.rendus.filter((x) => x.ref !== 'RF110');
      return versAccueil(etat, ctx, tour, garde, cleIntention(t, operation));
    }
    return corps(s, reponse, cleIntention(t, operation), {
      fin, parametres: parametresDe(j.parametres || {}, p.devise),
      tx: t.transaction || (s.brouillon?.transaction ? { id: s.brouillon.transaction, etat: 'attente' } : null), rendus: t.rendus,
    });
  }

  function versAccueil(etat: Etat, ctx: Contexte, tour: TourRecu, avant: Rendu[], cle: string, salutation = false) {
    const accueil = menu(etat, ctx, tour);
    const lignes = salutation ? accueil.texte.split('\n') : accueil.texte.split('\n').slice(1);
    const rendus = [...avant, ...(salutation ? accueil.rendus : accueil.rendus.slice(1))];
    return corps(etat.session, ecran([...avant.map((r) => r.texte), ...lignes].join('\n'), tour, longueur(tour)), cle,
      { options: accueil.options.map((t) => ecran(t, tour, longueur(tour))), rendus });
  }

  async function repondre(etat: Etat, tour: TourRecu, debut: number) {
    const s = etat.session;
    const canalAvant = s.canal;
    s.canal = canalDe(tour);
    etat.vu = Date.now();
    const langueDebut = s.langue;
    langueRecue(etat, tour.language ?? null);
    const brute = banqueApi({ profil: p.banque, cle: o.cle, trace: tour.trace_id, telephone: tour.phone, appeler: o.appeler, echeance: echeanceDe(tour, debut) });
    const ctx: Contexte = { ...o.ctx, banque: { ...brute, carnet: async () => (etat.carnet ??= await brute.carnet()) } };
    let texte = (tour.input?.text || '').trim();
    const tape = clavier(etat, ctx, tour, texte);
    if (tape && 'reponse' in tape) return tape.reponse;
    if (tape) texte = tape.texte;
    if (texte && !/^\*[\d*]+#$/.test(texte)) brute.prechauffer?.(!etat.carnet);
    // La parole n'est pas reconnue ici (aucun service tiers, aucun modèle de voix de la langue) : on le dit, et le
    // menu propose les touches du clavier
    if (tour.input?.type === 'audio') return versAccueil(etat, ctx, tour, [ctx.reponses.rendre({ ref: 'RF056' }, s.langue, canalDe(tour))], 'question');
    // Le code court (« *123# ») ou l'appel qui décroche (touche vide) ouvre la session
    if (appel(tour) && (!texte || /^\*[\d*]+#$/.test(texte))) return debutAppel(etat, ctx, tour, canalAvant);
    if (etat.choix) {
      const choisie = await choixDeLangue(etat, ctx, tour, texte);
      if (choisie) return choisie;
    }
    // La langue se lit dans ce que la personne a tapé, jamais dans la demande interne d'une ligne du menu
    await reconnaitre(etat, ctx, texte);
    if (appel(tour) && etat.accueil && !s.attente && /^\d$/.test(texte)) texte = menuDe(tour)[Number(texte) - 1]?.demande || texte;
    etat.accueil = false;
    return comprendreEtRepondre(etat, ctx, tour, texte, langueDebut);
  }

  // Mobile et web : un écran de l'application à traduire, sans conversation ni appel bancaire. La langue demandée,
  // sinon celle gardée pour ce numéro ; une langue que Mayem ne porte pas reçoit le français, déclaré tel
  async function traduireApplication(demande: { language?: string | null; phone?: string; strings?: Record<string, TexteEcran> }) {
    const choisie = demande.language ? p.langues[demande.language] || null : (demande.phone && (await o.preferences.lire(demande.phone))) || o.langueParDefaut;
    const nationale = choisie === o.ctx.nationale.code;
    const sources = nationale ? { pack: o.ctx.pack || null, ecrans: o.ctx.ecrans, reperes: o.ctx.reperes } : { pack: null };
    const { strings } = traduireEcran(demande.strings || {}, sources);
    return { language: nationale ? versService[choisie!] || choisie : versService.fr || 'fr', strings };
  }

  return async function tourDeCanal(requete: Request): Promise<Response> {
    const brut = await requete.text();
    const ecranApplication = lireEcran(brut);
    if (ecranApplication) return json(await traduireApplication(ecranApplication));
    const tour = lireTour(brut);
    if (!tour) return json(corps(nouvelleSession('', 'web', 'fr'), o.ctx.reponses.rendre({ ref: 'RF056' }, 'fr').texte, 'inconnue', { fin: true }));
    const debut = Date.now();
    let etat: Etat | null = null;
    let reponse;
    try {
      const cle = await empreinteNumero(tour.phone, o.sel);
      etat = await etatDe(tour, cle);
      reponse = await repondre(etat, tour, debut);
      if (vocal(tour)) ajouterVoix(reponse, etat.session.langue, new URL(requete.url).origin);
      await sansPanne(memoire.ecrire(cle, etat));
    } catch {
      // Quelle que soit la panne, le canal reçoit une réponse au contrat, jamais une page d'erreur. Les pannes de la
      // banque pendant une opération sont traitées plus tôt (traiter) ; ici on ne sait pas ce qui a été fait, on ne promet rien
      const s = etat?.session || nouvelleSession('', tour.channel, o.langueParDefaut);
      const texte = o.ctx.reponses.rendre({ ref: 'RF140' }, s.langue, canalDe(tour)).texte;
      reponse = corps(s, ecran(texte, tour, longueur(tour)), 'inconnue', { fin: appel(tour) });
    }
    return json(reponse);
  };
}
