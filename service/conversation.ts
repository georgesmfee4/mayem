// Le noyau conversationnel : une demande arrive d'un canal (application, web, USSD, SMS, voix, guichet), Mayem la
// comprend, pose une question s'il manque quelque chose ou s'il doute, fait confirmer avant tout mouvement
// d'argent, exécute auprès de la banque et répond avec des phrases validées. Chaque tour laisse une ligne de
// journal aux colonnes du tableau de bord du jury. Les canaux ne font que transporter le texte.
//
// Trois règles tiennent tout le reste :
// - rien ne part sans un « oui » à un récapitulatif qui redit montant, bénéficiaire, frais et total ;
// - dans le doute (intention faible, valeur manquante, contact ambigu, négation), on demande, on ne devine pas ;
// - l'état de l'opération ne dépend pas de la langue : on peut changer de langue au milieu sans rien perdre.

import { comprendre, normaliser, type Comprehension, type Contact, type Lexique, type Terme } from '../core/comprendre.ts';
import { apprendre, lexiqueDesHabitudes, motsInconnus, type Habitude } from '../core/habitudes.ts';
import type { Vocabulaires } from '../core/langue-probable.ts';
import type { Pack } from '../core/types.ts';
import type { Reperes, TraductionEcran } from './ecrans.ts';
import { empreinteOperation, type Operation } from '../core/operation.ts';
import type { Banque, Demande, Preparation, Refus, TypeEnvoi } from './banque.ts';
import { date, montant, pourcentage, telephone, type Morceau, type Rendu, type Reponses } from './reponses.ts';
import { ligneJournal, type LigneJournal, type Statut } from './journal.ts';
import type { Enregistrement } from './voix.ts';

type Attente = 'montant' | 'beneficiaire' | 'choix_contact' | 'confirmation' | 'type_facture' | 'correction';
type IntentionArgent = 'transfert' | 'credit' | 'facture' | 'retrait';

interface Brouillon {
  intention: IntentionArgent;
  montant?: number;
  nom?: string;
  telephone?: string;
  type?: TypeEnvoi;
  facture?: string;
  typeFacture?: string;
  // Codes des facturiers proposés en liste, pour une réponse par son numéro ; ce que la personne a dit de sa facture
  facturiers?: string[];
  dit?: string;
  frais?: number;
  // L'opération que la banque garde en attente depuis le récapitulatif
  transaction?: string;
}

export interface Session {
  id: string;
  canal: string;
  // 'fr' ou le code de la langue nationale
  langue: string;
  attente: Attente | null;
  brouillon: Brouillon | null;
  candidats: Contact[];
  // Dernière réponse, pour « répète »
  derniere: Morceau[];
  // Réponses de suite qui n'ont rien apporté à la question posée : à la troisième, on abandonne sans rien faire
  essais: number;
  // Devant un service relayé : l'opération complète lui est rendue (il récapitule, fait confirmer et exécute) ;
  // appelant : le numéro de la personne, pour un crédit sans autre numéro
  relais?: { appelant: string };
  // Mots que la personne a appris à Mayem pour elle seule (« retiens »), gardés par l'hébergeur avec sa langue
  habitudes?: Habitude[];
  // Mots inconnus de la dernière demande non comprise, puis l'intention comprise ensuite : ce que « retiens » apprend
  aApprendre?: { mots: string[]; intention?: string };
}

export interface Contexte {
  banque: Banque;
  reponses: Reponses;
  lexiques: Lexique[];
  termes: Terme[];
  nationale: { code: string; nom: string };
  // Choix de facture proposés au menu, dans l'ordre : le libellé vient du tableur des menus (« Électricité »)
  typesFacture: { type: string; ref: string }[];
  // Mots validés de chaque langue, pour reconnaître celle d'une demande quand le canal ne la dit pas
  vocabulaires?: Vocabulaires;
  // Lettre -> son écriture sur un canal à l'alphabet limité (USSD), décidée par les locuteurs
  gsm7?: Map<string, string>;
  gsm7Gardes?: Set<string>;
  // Le pack validé, les traductions d'écrans et leurs repères, pour traduire une application (service/ecrans.ts)
  pack?: Pack;
  ecrans?: TraductionEcran[];
  reperes?: Reperes;
  // Voix des locuteurs pour le téléphone, signées de trois noms : morceau (« RF001-1 ») -> enregistrement
  voix?: Map<string, Enregistrement>;
}

// pret : devant un service relayé, l'opération complète à lui transmettre. transaction : l'opération de la banque
// touchée à ce tour (préparée, exécutée ou annulée)
export interface Transaction { id: string; etat: 'attente' | 'executee' | 'annulee' }
export interface Tour { texte: string; rendus: Rendu[]; journal: LigneJournal; pret?: Operation; transaction?: Transaction }

interface Decision {
  morceaux: Morceau[];
  statut: Statut;
  validation: string;
  operation?: Operation;
  parametres?: Record<string, unknown>;
  pret?: Operation;
  transaction?: Transaction;
}

const ARGENT = new Set(['transfert', 'credit', 'facture', 'retrait']);
// Intentions qu'un mot appris peut porter, et le libellé validé du menu qui les dit. Jamais « oui » ni une
// correction : confirmer reste l'affaire du vocabulaire validé
const APPRENABLES: Record<string, string> = { solde: 'U01', transfert: 'U02', historique: 'U03', credit: 'U04', facture: 'U05', frais: 'U06' };
const SANS_CONTEXTE = new Set(['oui', 'non', 'corriger']);

export function nouvelleSession(id: string, canal: string, langue: string): Session {
  return { id, canal, langue, attente: null, brouillon: null, candidats: [], derniere: [], essais: 0 };
}

const r = (ref: string, valeurs?: Record<string, string>): Morceau => (valeurs ? { ref, valeurs } : { ref });
// Pour confirmer : la phrase entière, ou sur un écran USSD les deux choix du menu, déjà validés (« 1. Confirmer »).
// Un envoi se modifie aussi au récapitulatif : 3 pour le bénéficiaire, 4 pour le montant. Tant que leurs libellés
// n'ont pas de traduction validée, la langue nationale dit les termes validés seuls (« 3. Bénéficiaire »). L'écran
// USSD n'a la place que d'une ligne (182 signes) : « 3. Modifier », qui demande l'un ou l'autre.
function confirmer(s: Session, modifiable = false): Morceau[] {
  const choix: Morceau[] = [{ ref: 'U12', prefixe: '1. ' }, { ref: 'U13', prefixe: '2. ' }];
  if (!modifiable) return [{ ...r('RF033'), court: choix }];
  if (ecranCourt(s)) return [{ ...r('RF033'), court: [...choix, { ref: 'U44', prefixe: '3. ' }] }];
  return [r('RF033'), { ...r('RF039'), repli: [{ ref: 'U42', prefixe: '3. ' }, { ref: 'U43', prefixe: '4. ' }] }];
}
// Une correction sans nouvelle valeur : on demande celle que la personne nomme, sinon l'une ou l'autre
const QUOI_MODIFIER: Morceau = { ...r('RF045'), repli: [r('U18'), r('U19')] };
// Un écran USSD tient en 182 signes : pas d'annonce (« je répète », « je corrige ») devant une réponse redite,
// l'écran qui change suffit ; des listes plus courtes
const ecranCourt = (s: Session) => s.canal === 'ussd';
const annonces = (s: Session, morceaux: Morceau[]) => (ecranCourt(s) ? [] : morceaux);
const info = (morceaux: Morceau[], validation = 'information donnée'): Decision => ({ morceaux, statut: 'information', validation });
const question = (morceaux: Morceau[], validation: string): Decision => ({ morceaux, statut: 'clarification', validation });

function oublier(s: Session) {
  s.attente = null;
  s.brouillon = null;
  s.candidats = [];
  s.essais = 0;
}

// Les valeurs que la personne garde (une valeur écartée, « pas 5 000 », ne compte pas) : la dernière dite gagne
const dernier = <T extends { rejete: boolean }>(liste: T[]): T | undefined => liste.filter((v) => !v.rejete).pop();
const apporteValeur = (c: Comprehension) =>
  Boolean(dernier(c.montants) || dernier(c.contacts) || dernier(c.telephones) || c.facture || c.typeFacture);

async function contactDuNumero(ctx: Contexte, numero: string) {
  return (await ctx.banque.carnet()).find((c) => c.telephone === numero);
}

// « Essomba » pour « Paul Essomba » : un mot du nom qui ne désigne qu'un seul des homonymes proposés
function parNom(candidats: Contact[], texte: string): Contact | undefined {
  const mots = new Set(normaliser(texte).split(' '));
  const trouves = candidats.filter((k) => normaliser(k.nom).split(' ').some((m) => m.length > 2 && mots.has(m)));
  return trouves.length === 1 ? trouves[0] : undefined;
}

// Reporte dans le brouillon ce que la demande apporte ; rend les corrections faites, pour les annoncer
async function completer(ctx: Contexte, s: Session, b: Brouillon, c: Comprehension, texte = ''): Promise<Morceau[]> {
  const annonces: Morceau[] = [];
  // Une facture ou un retrait n'a qu'un nombre à dire : un nombre sans devise (« facture ENEO de 15000 ») est son montant,
  // sauf une touche de menu
  const nombre = (b.intention === 'facture' || b.intention === 'retrait') && !c.touche ? dernier(c.nombres) : undefined;
  const somme = dernier(c.montants) || (nombre && nombre.valeur >= 100 ? nombre : undefined);
  if (somme) {
    if (b.montant !== undefined && b.montant !== somme.valeur) annonces.push(r('RF040', { amount: montant(somme.valeur), amount_2: montant(b.montant) }));
    b.montant = somme.valeur;
  }
  if (b.intention === 'facture') b.dit = [b.dit, texte].filter(Boolean).join(' ');
  const choisi = s.attente !== 'choix_contact' ? undefined : c.touche ? s.candidats[Number(c.touche) - 1] : parNom(s.candidats, texte);
  const mention = dernier(c.contacts);
  const numero = dernier(c.telephones);
  const avant = b.telephone;
  if (choisi) definir(s, b, choisi);
  else if (mention && mention.contacts.length === 1) definir(s, b, mention.contacts[0]);
  else if (mention) { s.candidats = mention.contacts; b.telephone = undefined; b.nom = mention.contacts[0].nom.split(' ')[0]; }
  else if (numero) {
    const connu = await contactDuNumero(ctx, numero.numero);
    if (connu) definir(s, b, connu);
    else { s.candidats = []; b.telephone = numero.numero; b.nom = telephone(numero.numero); b.type = 'mobile'; }
  }
  if (avant && b.telephone && avant !== b.telephone) {
    annonces.push(mention || choisi ? r('RF041', { name: b.nom! }) : r('RF042', { phone: telephone(b.telephone) }));
  }
  if (c.facture) b.facture = c.facture;
  if (c.typeFacture) b.typeFacture = c.typeFacture;
  if (s.attente === 'type_facture' && b.facturiers) {
    // Facturiers de la banque : la réponse donne son numéro dans la liste, ou son nom
    const nomme = b.facturiers.find((code) => normaliser(texte).split(' ').includes(normaliser(code)));
    b.facture = c.touche ? b.facturiers[Number(c.touche) - 1] || b.facture : nomme || b.facture;
  } else if (s.attente === 'type_facture' && c.touche) b.typeFacture = ctx.typesFacture[Number(c.touche) - 1]?.type;
  return annonces;
}

// Un numéro hors du carnet n'a pas de nom : une phrase à nom ({name}) ne le prend jamais à la place d'un nom
const sansNom = (b: Brouillon) => !b.nom || b.nom === telephone(b.telephone || '');

// Tant que le récapitulatif n'a pas de traduction validée : les mêmes valeurs ligne à ligne, chaque ligne déjà
// validée (« Total à débiter », avant l'opération). Montant, bénéficiaire, frais et total y sont tous.
function lignesRecap(b: Brouillon, frais: number, total: number): Morceau[] {
  const envoi = sansNom(b) ? r('RF131', { amount: montant(b.montant!) }) : r('RF130', { amount: montant(b.montant!), name: b.nom! });
  return [envoi, r('RF132', { phone: telephone(b.telephone!) }), r('RF133', { amount: montant(frais) }), r('RF134', { amount: montant(total) })];
}

// Un bénéficiaire désigné sans ambiguïté met fin à tout choix en cours entre homonymes
function definir(s: Session, b: Brouillon, contact: Contact) {
  s.candidats = [];
  b.nom = contact.nom;
  b.telephone = contact.telephone;
  b.type = contact.type as TypeEnvoi;
}

function refus(raison: Refus, valeurs: { solde: number; total: number; plafond: number }): Morceau[] {
  if (raison === 'solde_insuffisant') {
    return [r('RF060', { amount: montant(valeurs.solde), amount_2: montant(valeurs.total) }), r('RF061', { amount: montant(valeurs.total - valeurs.solde) })];
  }
  if (raison === 'plafond_depasse') return [r('RF062', { amount: montant(valeurs.plafond) })];
  if (raison === 'facture_inconnue') return [r('RF094')];
  if (raison === 'facture_payee') return [r('RF095')];
  return [r('RF054')];
}

// La banque prépare l'opération (en attente, rien n'est débité) ; une correction garde la même opération, sauf si
// elle a expiré entre-temps
async function preparer(ctx: Contexte, b: Brouillon, demande: Demande): Promise<Preparation> {
  let preparation = b.transaction ? await ctx.banque.modifier(b.transaction, demande) : await ctx.banque.preparer(demande);
  if (!preparation.ok && preparation.refus === 'operation_expiree') {
    b.transaction = undefined;
    preparation = await ctx.banque.preparer(demande);
  }
  if (preparation.ok) { b.transaction = preparation.id; b.frais = preparation.frais; }
  return preparation;
}

const enAttente = (b: Brouillon, id: string): Transaction => ({ id, etat: 'attente' });

async function refuser(ctx: Contexte, s: Session, raison: Refus, b: Brouillon, parametres: Record<string, unknown>): Promise<Decision> {
  const validation = `refusée avant exécution : ${raison.replaceAll('_', ' ')}`;
  // Un numéro que la banque ne connaît pas : on redemande le bénéficiaire, sans perdre le montant
  if (raison === 'beneficiaire_inconnu') {
    const precision = sansNom(b) ? r('RF063') : r('RF057');
    Object.assign(b, { telephone: undefined, nom: undefined });
    s.attente = 'beneficiaire';
    return { morceaux: [precision], statut: 'refusee', validation, parametres };
  }
  if (raison === 'operation_expiree') { oublier(s); return { morceaux: [r('RF065')], statut: 'refusee', validation, parametres }; }
  const frais = b.intention === 'transfert' && b.montant !== undefined ? await ctx.banque.frais(b.montant, b.type || 'mobile') : 0;
  const valeurs = { solde: await ctx.banque.solde(), total: (b.montant || 0) + frais, plafond: await ctx.banque.plafond() };
  // L'opération reste ouverte sur le montant : la personne peut proposer une somme plus petite
  if (raison === 'solde_insuffisant' || raison === 'plafond_depasse' || raison === 'montant_invalide') s.attente = 'montant';
  else oublier(s);
  return { morceaux: refus(raison, valeurs), statut: 'refusee', validation, parametres: { ...parametres, frais, total: valeurs.total } };
}

async function avancerTransfert(ctx: Contexte, s: Session, b: Brouillon): Promise<Decision> {
  if (b.montant === undefined) { s.attente = 'montant'; return question([b.nom && !s.candidats.length && !sansNom(b) ? r('RF051', { name: b.nom }) : r('RF030')], 'montant demandé'); }
  if (s.candidats.length) {
    s.attente = 'choix_contact';
    const liste = s.candidats.map((c, i): Morceau => ({ fait: `${i + 1}. ${c.nom}, ${telephone(c.telephone)}` }));
    return question([r('RF050', { name: b.nom! }), ...liste], 'contact ambigu : choix demandé');
  }
  if (!b.telephone) { s.attente = 'beneficiaire'; return question([{ ...r('RF052', { amount: montant(b.montant) }), repli: r('RF031') }], 'bénéficiaire demandé'); }
  if (s.relais) return pret(s, { intention: 'transfert', montant: b.montant, telephone: b.telephone }, { montant: b.montant, beneficiaire: b.nom, telephone: b.telephone });
  const parametres = { montant: b.montant, beneficiaire: b.nom, telephone: b.telephone, type: b.type };
  const p = await preparer(ctx, b, { intention: 'transfert', montant: b.montant, telephone: b.telephone, nom: b.nom!, type: b.type || 'mobile' });
  if (!p.ok) return refuser(ctx, s, p.refus, b, parametres);
  s.attente = 'confirmation';
  const valeurs = { amount: montant(b.montant), phone: telephone(b.telephone), fee: montant(p.frais), amount_2: montant(p.total) };
  const recap = sansNom(b) ? r('RF037', valeurs) : r('RF032', { ...valeurs, name: b.nom! });
  return {
    morceaux: [{ ...recap, repli: lignesRecap(b, p.frais, p.total), court: lignesRecap(b, p.frais, p.total) }, ...confirmer(s, true)],
    statut: 'en_attente_confirmation', validation: 'récapitulatif présenté, confirmation demandée',
    operation: { intention: 'transfert', montant: b.montant, telephone: b.telephone }, parametres: { ...parametres, frais: p.frais, total: p.total },
    transaction: enAttente(b, p.id),
  };
}

async function avancerCredit(ctx: Contexte, s: Session, b: Brouillon): Promise<Decision> {
  if (b.montant === undefined) { s.attente = 'montant'; return question([r('RF083')], 'montant demandé'); }
  if (!b.telephone) b.telephone = s.relais?.appelant || (await ctx.banque.client()).telephone;
  if (s.relais) return pret(s, { intention: 'credit', montant: b.montant, telephone: b.telephone }, { montant: b.montant, telephone: b.telephone });
  const parametres = { montant: b.montant, telephone: b.telephone, total: b.montant };
  const p = await preparer(ctx, b, { intention: 'credit', montant: b.montant, telephone: b.telephone });
  if (!p.ok) return refuser(ctx, s, p.refus, b, parametres);
  s.attente = 'confirmation';
  return {
    morceaux: [r('RF081', { amount: montant(b.montant), phone: telephone(b.telephone) }), ...confirmer(s)],
    statut: 'en_attente_confirmation', validation: 'récapitulatif présenté, confirmation demandée',
    operation: { intention: 'credit', montant: b.montant, telephone: b.telephone }, parametres: { ...parametres, total: p.total },
    transaction: enAttente(b, p.id),
  };
}

// Une banque qui encaisse par facturier et montant : le facturier (choisi dans sa liste, ou reconnu au genre de
// facture dit), puis le montant, puis le récapitulatif avec les frais et le total de la banque
async function avancerFacturier(ctx: Contexte, s: Session, b: Brouillon): Promise<Decision> {
  const liste = await ctx.banque.facturiers!();
  // Un « numéro de facture » que la banque ne connaît pas comme facturier est le montant (« facture 15000 »)
  if (b.facture && !liste.some((f) => f.code === b.facture)) {
    if (/^\d+$/.test(b.facture) && b.montant === undefined) b.montant = Number(b.facture);
    b.facture = undefined;
  }
  const mots = normaliser(b.dit || '').split(' ');
  if (!b.facture) b.facture = liste.find((f) => mots.includes(normaliser(f.code)))?.code;
  if (!b.facture && b.typeFacture) b.facture = liste.find((f) => f.type === b.typeFacture)?.code;
  if (!b.facture) {
    s.attente = 'type_facture';
    b.facturiers = liste.map((f) => f.code);
    // Les noms des facturiers sont des noms propres : ils ne se traduisent pas
    return question([r('RF090'), ...liste.map((f, i): Morceau => ({ fait: `${i + 1}. ${f.code}` }))], 'facturier demandé');
  }
  if (b.montant === undefined) { s.attente = 'montant'; return question([r('U18')], 'montant de la facture demandé'); }
  const parametres = { facture: b.facture, montant: b.montant };
  const p = await preparer(ctx, b, { intention: 'facture', montant: b.montant, facture: b.facture });
  if (!p.ok) return refuser(ctx, s, p.refus, b, parametres);
  s.attente = 'confirmation';
  return {
    morceaux: [r('RF092', { ref: b.facture, amount: montant(b.montant) }), r('RF133', { amount: montant(p.frais) }), r('RF134', { amount: montant(p.total) }), ...confirmer(s)],
    statut: 'en_attente_confirmation', validation: 'récapitulatif présenté, confirmation demandée',
    operation: { intention: 'facture', montant: b.montant, facture: b.facture }, parametres: { ...parametres, frais: p.frais, total: p.total },
    transaction: enAttente(b, p.id),
  };
}

// Un retrait : le montant, puis le récapitulatif (montant, frais et total de la banque), confirmé au tour suivant
async function avancerRetrait(ctx: Contexte, s: Session, b: Brouillon): Promise<Decision> {
  if (b.montant === undefined) { s.attente = 'montant'; return question([r('U18')], 'montant du retrait demandé'); }
  const parametres = { montant: b.montant };
  const p = await preparer(ctx, b, { intention: 'retrait', montant: b.montant });
  if (!p.ok) return refuser(ctx, s, p.refus, b, parametres);
  s.attente = 'confirmation';
  // Tant que la phrase n'a pas de traduction validée : « Retrait » et « Montant », deux lignes validées
  const annonce: Morceau = { ...r('RF138', { amount: montant(b.montant) }), repli: [r('G03'), r('RF131', { amount: montant(b.montant) })] };
  return {
    morceaux: [annonce, r('RF133', { amount: montant(p.frais) }), r('RF134', { amount: montant(p.total) }), ...confirmer(s)],
    statut: 'en_attente_confirmation', validation: 'récapitulatif présenté, confirmation demandée',
    operation: { intention: 'retrait', montant: b.montant }, parametres: { ...parametres, frais: p.frais, total: p.total },
    transaction: enAttente(b, p.id),
  };
}

async function avancerFacture(ctx: Contexte, s: Session, b: Brouillon): Promise<Decision> {
  if (ctx.banque.facturiers) return avancerFacturier(ctx, s, b);
  const factures = await ctx.banque.factures();
  const facture = b.facture ? factures.find((f) => f.numero === b.facture)
    : b.typeFacture ? factures.find((f) => f.type === b.typeFacture && !f.payee) : undefined;
  if (!facture && !b.facture && !b.typeFacture) {
    s.attente = 'type_facture';
    const liste = ctx.typesFacture.map((t, i): Morceau => ({ ref: t.ref, prefixe: `${i + 1}. ` }));
    return question([r('RF090'), ...liste], 'type de facture demandé');
  }
  if (!facture) { oublier(s); return { morceaux: [r('RF094')], statut: 'refusee', validation: 'facture introuvable', parametres: { facture: b.facture, type: b.typeFacture } }; }
  if (facture.payee) { oublier(s); return { morceaux: [r('RF095')], statut: 'refusee', validation: 'facture déjà payée', parametres: { facture: facture.numero } }; }
  b.facture = facture.numero;
  b.montant = facture.montant;
  const parametres = { facture: facture.numero, type: facture.type, montant: facture.montant, total: facture.montant };
  const p = await preparer(ctx, b, { intention: 'facture', montant: facture.montant, facture: facture.numero });
  if (!p.ok) return refuser(ctx, s, p.refus, b, parametres);
  s.attente = 'confirmation';
  return {
    morceaux: [r('RF092', { ref: facture.numero, amount: montant(facture.montant) }), ...confirmer(s)],
    statut: 'en_attente_confirmation', validation: 'récapitulatif présenté, confirmation demandée',
    operation: { intention: 'facture', montant: facture.montant, facture: facture.numero }, parametres: { ...parametres, total: p.total },
    transaction: enAttente(b, p.id),
  };
}

const AVANCER = { transfert: avancerTransfert, credit: avancerCredit, facture: avancerFacture, retrait: avancerRetrait };

// Service relayé : l'opération complète part au service, qui récapitule, fait confirmer et exécute avec ses écrans
function pret(s: Session, operation: Operation, parametres: Record<string, unknown>): Decision {
  oublier(s);
  return { morceaux: [], statut: 'en_attente_confirmation', validation: 'opération complète, relayée au service qui récapitule et fait confirmer', operation, parametres, pret: operation };
}

const ESSAIS_MAX = 3;
const etatDe = (s: Session) => JSON.stringify([s.attente, s.brouillon, s.candidats.map((k) => k.id)]);

// Une réponse qui n'apporte rien à la question posée : une question plus précise, toujours validée, plutôt que la
// même. À la troisième réponse sans suite, rien n'est fait : on le dit et on rappelle ce que Mayem sait faire.
async function relancer(ctx: Contexte, s: Session, texte: string): Promise<Decision> {
  s.essais += 1;
  if (s.essais >= ESSAIS_MAX) {
    oublier(s);
    return { morceaux: [r('RF056'), r('RF110')], statut: 'annulee', validation: `${ESSAIS_MAX} réponses sans suite : abandonnée, rien exécuté` };
  }
  if (s.attente === 'montant') return question([r('RF054')], 'montant non compris : redemandé');
  if (s.attente === 'beneficiaire') {
    // Des chiffres qui ne font pas un numéro, ou un nom absent du carnet : on dit lequel des deux
    const precision = /\d/.test(texte) ? r('RF063') : /\p{L}/u.test(texte) ? r('RF057') : r('RF031');
    return question([precision], 'bénéficiaire non compris : précision demandée');
  }
  if (s.attente === 'confirmation') return question(confirmer(s, s.brouillon?.intention === 'transfert'), 'confirmation redemandée');
  if (s.attente === 'correction') return question([QUOI_MODIFIER], 'correction non comprise : montant ou bénéficiaire redemandé');
  return { ...(await AVANCER[s.brouillon!.intention](ctx, s, s.brouillon!)), validation: 'réponse sans suite : choix redemandé' };
}

const operationDe = (b: Brouillon): Operation =>
  ({ intention: b.intention, montant: b.montant!, ...(b.facture ? { facture: b.facture } : { telephone: b.telephone }) });

// Tant que la phrase n'a pas de traduction validée : « Transfert effectué » et la référence, deux lignes validées
function transfertFait(b: Brouillon, reference: string): Morceau {
  const fait = sansNom(b) ? r('RF038', { amount: montant(b.montant!), phone: telephone(b.telephone!), ref: reference })
    : r('RF034', { name: b.nom!, amount: montant(b.montant!), ref: reference });
  return { ...fait, repli: [r('RF135'), r('RF136', { ref: reference })] };
}

async function executer(ctx: Contexte, s: Session): Promise<Decision> {
  const b = s.brouillon!;
  const operation = operationDe(b);
  const id = b.transaction!;
  const resultat = await ctx.banque.confirmer(id);
  const parametres = { montant: b.montant, beneficiaire: b.nom, telephone: b.telephone, facture: b.facture, frais: b.frais };
  if (!resultat.ok) return { ...(await refuser(ctx, s, resultat.refus, b, parametres)), operation };
  const fin = r('RF035', { amount: montant(resultat.solde) });
  const morceaux = b.intention === 'transfert' ? [transfertFait(b, resultat.reference), fin]
    : b.intention === 'retrait' ? [r('RF139', { amount: montant(b.montant!), fee: montant(b.frais ?? 0), amount_2: montant(resultat.solde) })]
    : b.intention === 'credit' ? [r('RF082', { amount: montant(b.montant!), phone: telephone(b.telephone!) }), fin]
      : [r('RF093', { amount: montant(b.montant!), ref: resultat.reference }), fin];
  oublier(s);
  return { morceaux, statut: 'executee', validation: `confirmée par l'utilisateur, exécutée (${resultat.reference})`, operation,
    parametres: { ...parametres, reference: resultat.reference }, transaction: { id, etat: 'executee' } };
}

async function solde(ctx: Contexte, c: Comprehension): Promise<Decision> {
  const disponible = await ctx.banque.solde();
  const vise = dernier(c.montants);
  const morceaux = [r('RF010', { amount: montant(disponible) })];
  if (vise) morceaux.push(disponible >= vise.valeur ? r('RF012', { amount: montant(disponible - vise.valeur) }) : r('RF061', { amount: montant(vise.valeur - disponible) }));
  return { ...info(morceaux), parametres: { solde: disponible, ...(vise ? { montant: vise.valeur } : {}) } };
}

const JOURS: Record<string, number> = { jour: 0, hier: 1, semaine: 6, mois: 30 };
function dansPeriode(jour: string, aujourdhui: string, periode: string) {
  const ecart = (Date.parse(aujourdhui) - Date.parse(jour)) / 86400000;
  return periode === 'hier' ? ecart === 1 : periode === 'mois' ? jour.slice(0, 7) === aujourdhui.slice(0, 7) : ecart >= 0 && ecart <= JOURS[periode];
}

async function depenses(ctx: Contexte, c: Comprehension): Promise<Decision> {
  const periode = c.periode || 'semaine';
  const aujourdhui = await ctx.banque.aujourdhui();
  const total = (await ctx.banque.historique())
    .filter((m) => m.type !== 'recu' && dansPeriode(m.date, aujourdhui, periode))
    .reduce((somme, m) => somme + m.montant, 0);
  const ref = { jour: 'RF014', hier: 'RF015', semaine: 'RF016', mois: 'RF017' }[periode] || 'RF016';
  return { ...info([r(ref, { amount: montant(total) })]), parametres: { periode, total } };
}

const LIGNES: Record<string, string> = { envoi: 'RF021', recu: 'RF022', credit: 'RF023', facture: 'RF024' };

// maximum : nombre d'opérations qu'un écran peut montrer
async function historique(ctx: Contexte, c: Comprehension, maximum: number): Promise<Decision> {
  let mouvements = await ctx.banque.historique();
  const qui = dernier(c.contacts);
  if (qui) {
    const arrive = mouvements.find((m) => m.type === 'recu' && qui.contacts.some((k) => k.id === m.contact));
    return arrive
      ? { ...info([r('RF026', { name: arrive.nom, amount: montant(arrive.montant), date: date(arrive.date) })]), parametres: { contact: arrive.nom } }
      : { ...info([r('RF025')]), parametres: { contact: qui.contacts.map((k) => k.nom) } };
  }
  if (c.periode) {
    const aujourdhui = await ctx.banque.aujourdhui();
    mouvements = mouvements.filter((m) => dansPeriode(m.date, aujourdhui, c.periode!));
  }
  const nombre = Math.min(maximum, Math.max(1, c.nombres[0]?.valeur || 3));
  const choisis = mouvements.slice(0, nombre);
  if (!choisis.length) return info([r('RF025')]);
  const lignes = choisis.map((m) => r(LIGNES[m.type], { date: date(m.date), amount: montant(m.montant), name: m.nom }));
  return { ...info([r('RF020', { count: String(choisis.length) }), ...lignes]), parametres: { nombre: choisis.length, periode: c.periode } };
}

// court : sur un écran USSD, le barème sans la définition (« expliquer les frais » la donne), sans la mention des envois gratuits
async function frais(ctx: Contexte, c: Comprehension, court: boolean): Promise<Decision> {
  const vise = dernier(c.montants);
  const mention = dernier(c.contacts);
  const contact = mention && mention.contacts.length === 1 ? mention.contacts[0] : undefined;
  if (!vise) {
    const bareme = await ctx.banque.bareme('mobile');
    const tarif = bareme ? [r('RF072', { percent: pourcentage(bareme.taux), amount: montant(bareme.min), amount_2: montant(bareme.max) })] : [];
    const gratuit = (await ctx.banque.bareme('interne'))?.taux === 0 ? [r('RF071')] : [];
    return info([...(court && tarif.length ? [] : [r('RF073')]), ...tarif, ...gratuit]);
  }
  const type = (contact?.type as TypeEnvoi) || 'mobile';
  const cout = await ctx.banque.frais(vise.valeur, type);
  const morceaux = [r('RF070', { amount: montant(vise.valeur), fee: montant(cout), amount_2: montant(vise.valeur + cout) })];
  if (!contact && !court && (await ctx.banque.bareme('interne'))?.taux === 0) morceaux.push(r('RF071'));
  return { ...info(morceaux), parametres: { montant: vise.valeur, type, frais: cout, total: vise.valeur + cout, ...(contact ? { beneficiaire: contact.nom } : {}) } };
}

async function nouvelleOperation(ctx: Contexte, s: Session, intention: IntentionArgent, c: Comprehension): Promise<Decision> {
  oublier(s);
  s.brouillon = { intention };
  await completer(ctx, s, s.brouillon, c, c.texte);
  return AVANCER[intention](ctx, s, s.brouillon);
}

function changerLangue(ctx: Contexte, s: Session, c: Comprehension): Decision {
  const vers = c.langue === 'fr' ? 'fr' : ctx.nationale.code;
  s.langue = vers;
  // En français, un nom de langue s'écrit en minuscules : « nous continuons en bulu »
  const morceaux = [r('RF100', { langue: vers === 'fr' ? 'français' : ctx.nationale.nom.toLowerCase() })];
  if (!s.attente) return { ...info(morceaux, `langue changée : ${vers}`), parametres: { langue: vers } };
  // Une opération en cours reprend là où elle en était, dans la nouvelle langue, avec la même empreinte
  const enConfirmation = s.attente === 'confirmation' && s.brouillon;
  return {
    morceaux: [...annonces(s, morceaux), ...s.derniere],
    statut: enConfirmation ? 'en_attente_confirmation' : 'clarification',
    validation: `langue changée : ${vers} ; opération en cours reprise`,
    parametres: { langue: vers },
    ...(enConfirmation ? { operation: operationDe(s.brouillon!) } : {}),
  };
}

// Réponse à la demande, selon l'état de la conversation
async function decider(ctx: Contexte, s: Session, c: Comprehension, texte: string): Promise<Decision> {
  if (c.intention === 'annuler' || (c.intention === 'non' && s.attente && s.attente !== 'confirmation')) {
    const enCours = Boolean(s.brouillon);
    oublier(s);
    return enCours ? { morceaux: [r('RF066')], statut: 'annulee', validation: 'annulée par l\'utilisateur' } : info([r('RF068')]);
  }
  if (c.intention === 'langue' && c.langue) return changerLangue(ctx, s, c);
  if (c.intention === 'expliquer' && c.terme && s.attente && s.brouillon) return expliquerEnCours(s, c);
  if (c.intention === 'retenir') return retenir(ctx, s, texte);
  if (c.intention === 'oublier') { s.habitudes = []; return info([r('RF117')], 'mots appris oubliés pour ce numéro'); }
  // « N'envoie pas 5 000, envoie 10 000 » pendant une opération est une correction : la négation n'annule que si
  // aucune nouvelle valeur n'est gardée
  const corrige = Boolean(s.brouillon) && apporteValeur(c);
  if (c.negation && !corrige && (ARGENT.has(c.intention || '') || (s.brouillon && !c.intention))) {
    oublier(s);
    return { morceaux: [{ ...r('RF067'), repli: r('RF066') }], statut: 'annulee', validation: 'demande négative : rien exécuté' };
  }
  if (s.attente === 'confirmation' && s.brouillon) {
    if (apporteValeur(c)) return corriger(ctx, s, c, texte);
    const nouvelle = montantRepris(c, s.brouillon);
    if (nouvelle) return corriger(ctx, s, nouvelle, texte);
    if (c.intention === 'oui' || c.touche === '1') return executer(ctx, s);
    if (c.intention === 'non' || c.touche === '2') { oublier(s); return { morceaux: [r('RF066')], statut: 'annulee', validation: 'refusée par l\'utilisateur' }; }
    const transfert = s.brouillon.intention === 'transfert';
    if (transfert && c.touche === '3') return demanderCorrection(s, ecranCourt(s) ? null : 'beneficiaire');
    if (transfert && c.touche === '4') return demanderCorrection(s, 'montant');
    if (c.intention === 'corriger') return demanderCorrection(s, c.champ);
    if (c.intention === 'repeter') return question([...annonces(s, [r('RF111')]), ...s.derniere], 'confirmation redemandée');
    if (!c.intention) return relancer(ctx, s, texte);
  } else if (s.attente && s.brouillon && c.intention === 'corriger' && !apporteValeur(c)) {
    return demanderCorrection(s, c.champ);
  } else if (s.attente === 'correction' && s.brouillon && c.champ && !apporteValeur(c)) {
    // « le montant », « bénéficiaire » : la réponse à « montant ou bénéficiaire ? » fait demander cette valeur
    return demanderCorrection(s, c.champ);
  } else if (s.attente && s.brouillon && (!c.intention || SANS_CONTEXTE.has(c.intention) || c.intention === s.brouillon.intention)) {
    // À « À qui ? », des chiffres seuls qui ne font pas un numéro sont un numéro mal tapé, pas un nouveau montant
    if (s.attente === 'beneficiaire' && /^[\d\s+]+$/.test(texte) && !dernier(c.telephones)) return relancer(ctx, s, texte);
    const avant = etatDe(s);
    const corrections = await completer(ctx, s, s.brouillon, c, texte);
    if (!corrections.length && etatDe(s) === avant) return relancer(ctx, s, texte);
    s.essais = 0;
    const suite = await AVANCER[s.brouillon.intention](ctx, s, s.brouillon);
    return { ...suite, morceaux: [...annonces(s, corrections), ...suite.morceaux] };
  }
  return nouvelleDemande(ctx, s, c);
}

// « retiens » : les mots inconnus de cette demande (« retiens que ntanya ») ou, à défaut, ceux de la dernière demande
// non comprise prennent l'intention comprise depuis, pour cette personne seulement. L'opération en cours continue.
async function retenir(ctx: Contexte, s: Session, texte: string): Promise<Decision> {
  const carnet = await ctx.banque.carnet().catch(() => []);
  const dits = motsInconnus(texte, ctx.lexiques, carnet);
  const mots = dits.length ? dits : s.aApprendre?.mots || [];
  const intention = s.aApprendre?.intention;
  if (!intention || !mots.length) return question([r('RF116')], 'rien à retenir : aucun mot inconnu ou aucune intention comprise');
  s.habitudes = apprendre(s.habitudes || [], mots, intention);
  s.aApprendre = { mots: [], intention };
  const appris = s.habitudes.filter((h) => mots.includes(h.mot)).map((h) => h.mot);
  const morceaux = [r('RF115', { word: appris.join(', ') }), r(APPRENABLES[intention])];
  // Tant que la phrase n'a pas de traduction validée, le libellé qui la complète reste en français avec elle
  const enFrancais = s.langue !== 'fr' && !ctx.reponses.rendre(morceaux[0], s.langue, s.canal).traduit;
  return { ...info(enFrancais ? morceaux.map((m) => ({ fait: ctx.reponses.rendre(m, 'fr', s.canal).texte })) : morceaux,
    `appris pour ce numéro : ${appris.join(', ')} -> ${intention}`), parametres: { appris, intention } };
}

// Ce que « retiens » apprendra : une demande non comprise donne ses mots inconnus, une demande comprise ensuite son intention
function noterPourApprendre(s: Session, c: Comprehension, decision: Decision, inconnus: () => string[]) {
  if (!c.intention && decision.statut === 'clarification' && !s.brouillon) s.aApprendre = { mots: inconnus() };
  else if (c.intention && c.intention in APPRENABLES) s.aApprendre = { mots: s.aApprendre?.mots || [], intention: c.intention };
}

function demanderCorrection(s: Session, champ: string | null): Decision {
  const b = s.brouillon!;
  if (b.intention !== 'transfert') {
    s.attente = b.intention === 'facture' ? 'type_facture' : 'beneficiaire';
    return question([r('RF044')], 'correction : nouvelle valeur demandée');
  }
  if (champ === 'montant') { s.attente = 'montant'; return question([r('RF030')], 'correction : nouveau montant demandé'); }
  if (champ === 'beneficiaire') { s.attente = 'beneficiaire'; return question([r('RF031')], 'correction : nouveau bénéficiaire demandé'); }
  s.attente = 'correction';
  return question([QUOI_MODIFIER], 'correction : montant ou bénéficiaire demandé');
}

// « Non, 10 000 » au récapitulatif : le « non » écarte la somme dite juste après, mais une somme autre que celle du
// récapitulatif ne peut être que la bonne. Une négation d'action (« n'envoie pas 10 000 ») n'en est jamais une.
function montantRepris(c: Comprehension, b: Brouillon): Comprehension | null {
  if (c.intention !== 'non' || c.negation || apporteValeur(c) || c.montants.length !== 1) return null;
  const [somme] = c.montants;
  return somme.valeur !== b.montant ? { ...c, montants: [{ ...somme, rejete: false }] } : null;
}

// Expliquer un mot au milieu d'une opération : l'explication validée, puis la question en cours, opération gardée
function expliquerEnCours(s: Session, c: Comprehension): Decision {
  return info([r(c.terme!.ref), ...s.derniere], `terme expliqué : ${c.terme!.terme} ; opération en cours reprise`);
}

async function corriger(ctx: Contexte, s: Session, c: Comprehension, texte: string): Promise<Decision> {
  const corrections = await completer(ctx, s, s.brouillon!, c, texte);
  const suite = await AVANCER[s.brouillon!.intention](ctx, s, s.brouillon!);
  return { ...suite, morceaux: [...annonces(s, corrections), ...suite.morceaux], validation: `corrigée avant exécution ; ${suite.validation}` };
}

async function nouvelleDemande(ctx: Contexte, s: Session, c: Comprehension): Promise<Decision> {
  const intention = c.intention;
  if (intention && ARGENT.has(intention)) return nouvelleOperation(ctx, s, intention as IntentionArgent, c);
  oublier(s);
  switch (intention) {
    case 'solde': return solde(ctx, c);
    case 'historique': return historique(ctx, c, ecranCourt(s) ? 2 : 10);
    case 'depenses': return depenses(ctx, c);
    case 'frais': return frais(ctx, c, ecranCourt(s));
    case 'expliquer': return c.terme ? info([r(c.terme.ref)], `terme expliqué : ${c.terme.terme}`) : question([r('RF056')], 'terme non reconnu');
    case 'aide': return info([r('RF110')]);
    // Chaque langue s'annonce sous son propre nom, qui ne se traduit pas : c'est l'usage de tout choix de langue
    case 'langue': return question([r('RF102'), { fait: '1. Français' }, { fait: `2. ${ctx.nationale.nom}` }], 'choix de la langue demandé');
    case 'repeter': return info([...annonces(s, [r('RF111')]), ...s.derniere], 'dernière réponse répétée');
    case 'saluer': return saluer(ctx);
    case 'terminer': return info([r('RF112')]);
    case 'oui': case 'non': case 'corriger': return info([r('RF068'), r('RF110')]);
  }
  // Une intention comprise que la banque branchée ne propose pas : le dire, plutôt que « je n'ai pas compris »
  if (intention) return info([r('RF120')], `intention comprise sans opération correspondante ici : ${intention}`);
  if (c.hesitation.includes('transfert') && c.hesitation.includes('credit')) return question([r('RF053')], `hésitation : ${c.hesitation.join(' ou ')}`);
  // Une intention qui ne ressort pas clairement : on le dit, et on rappelle ce que Mayem sait faire, pour que la
  // personne ait toujours de quoi répondre
  return question([r('RF056'), r('RF110')], c.hesitation.length ? `hésitation : ${c.hesitation.join(' ou ')}` : 'demande non comprise');
}

// Saluer et demander ce que la personne veut. Sans le prénom (banque injoignable), le même accueil sans nom : une
// salutation ne doit jamais devenir une panne
async function saluer(ctx: Contexte): Promise<Decision> {
  const prenom = await ctx.banque.client().then((c) => c.prenom, () => '');
  return info(prenom ? [r('RF001', { name: prenom })] : [r('RF003'), r('RF002')], 'salutation');
}

// Les mots appris par la personne ne comptent qu'après le vocabulaire validé, et jamais pour « retiens » ou « oublie » :
// une habitude ne peut pas empêcher de l'effacer
function comprendreAvecHabitudes(ctx: Contexte, s: Session, texte: string, carnet: Contact[]): Comprehension {
  const validee = comprendre(texte, { lexiques: ctx.lexiques, carnet, termes: ctx.termes });
  if (!s.habitudes?.length || validee.intention === 'retenir' || validee.intention === 'oublier') return validee;
  return comprendre(texte, { lexiques: [...ctx.lexiques, lexiqueDesHabitudes(s.habitudes)], carnet, termes: ctx.termes });
}

// La liste des contacts vient de la banque, qui peut être lente (près de 10 s au bac à sable) : une demande qui ne peut
// viser personne est comprise sans l'attendre. C'est le cas d'une saisie sans lettre ni numéro de téléphone (un
// montant, une touche) ou, hors opération en cours, d'une intention qui ne lit jamais un contact, dite sans mot inconnu
const SANS_CONTACT = new Set(['solde', 'expliquer', 'aide', 'langue', 'repeter', 'saluer', 'terminer']);
export function carnetInutile(ctx: Contexte, s: Session, texte: string): boolean {
  const c = comprendreAvecHabitudes(ctx, s, texte, []);
  if (c.telephones.length) return false;
  if (!/\p{L}/u.test(texte)) return true;
  return !s.attente && !s.brouillon && Boolean(c.intention && SANS_CONTACT.has(c.intention)) && !motsInconnus(texte, ctx.lexiques).length;
}

export async function traiter(ctx: Contexte, s: Session, texte: string): Promise<Tour> {
  const debut = performance.now();
  // Comprendre ne dépend pas de la banque : sans carnet, on comprend sans les contacts, et seule une opération qui a
  // besoin de la banque dira qu'elle ne répond pas
  const carnet = carnetInutile(ctx, s, texte) ? [] : await ctx.banque.carnet().catch(() => []);
  const comprise = comprendreAvecHabitudes(ctx, s, texte, carnet);
  // Un terme seul (« bénéficiaire ») pendant une question de Mayem y répond : ce n'est pas une demande d'explication
  const c = comprise.termeSeul && s.attente ? { ...comprise, intention: null, score: 0 } : comprise;
  let decision: Decision;
  const erreurs: string[] = [];
  const enCours = s.brouillon?.transaction;
  try {
    decision = await decider(ctx, s, c, texte);
  } catch (e) {
    // Une panne ne laisse jamais une opération à moitié faite : on oublie tout et on le dit
    oublier(s);
    erreurs.push(e instanceof Error ? e.message : String(e));
    decision = { morceaux: [r('RF064')], statut: 'erreur', validation: 'erreur technique : rien exécuté' };
  }
  noterPourApprendre(s, c, decision, () => motsInconnus(texte, ctx.lexiques, carnet));
  if (enCours && s.brouillon?.transaction !== enCours && decision.statut !== 'executee') {
    await ctx.banque.annuler(enCours).catch((e) => erreurs.push(e instanceof Error ? e.message : String(e)));
    decision = { ...decision, transaction: { id: enCours, etat: 'annulee' } };
  }
  const rendus = decision.morceaux.map((m) => ctx.reponses.rendre(m, s.langue, s.canal));
  if (c.intention !== 'repeter' || !s.derniere.length) s.derniere = decision.morceaux.filter((m) => !('ref' in m && (m.ref === 'RF111' || m.ref === 'RF100')));
  const empreinte = decision.operation ? await empreinteOperation(decision.operation) : null;
  const journal = ligneJournal({ session: s, comprehension: c, decision, rendus, empreinte, erreurs, duree: performance.now() - debut });
  return { texte: rendus.map((x) => x.texte).join('\n'), rendus, journal, ...(decision.pret ? { pret: decision.pret } : {}),
    ...(decision.transaction ? { transaction: decision.transaction } : {}) };
}
