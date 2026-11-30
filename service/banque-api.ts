// Une banque distante, décrite par le profil du service (chemins, en-têtes, noms des champs, codes de refus) : le
// noyau la voit comme la banque simulée. Chaque appel porte la clé de l'équipe et l'identifiant du tour reçu de la
// passerelle des canaux, pour que le journal du service relie chaque intention déclarée aux appels réellement faits.
// L'adresse de la banque vient du profil, jamais de la requête reçue : la clé ne part que vers elle.

import type { Contact } from '../core/comprendre.ts';
import type { Banque, Demande, Facturier, Mouvement, Preparation, Refus } from './banque.ts';

type Appel = 'compte' | 'historique' | 'beneficiaires' | 'frais' | 'facturiers' | 'preparer' | 'modifier' | 'confirmer' | 'annuler';

export interface ProfilBanque {
  base: string;
  entetes: { cle: string; trace: string };
  // Attente maximale d'un appel ; le délai du canal (echeance) passe avant : l'USSD n'attend jamais 6 secondes
  delai_ms: number;
  plafond: number;
  chemins: Record<Appel, string>;
  types: Record<Demande['intention'], string>;
  // Code d'erreur du service -> refus du noyau ; un code absent du profil est une panne
  refus: Record<string, Refus>;
  // Nom des champs dans les réponses du service, par ordre de préférence (« error.code » : champ imbriqué)
  champs: Record<string, string[]>;
  // Valeurs du sens d'une opération qui disent qu'elle est entrée sur le compte
  entrant: string[];
  // États d'une opération qui n'a rien fait sur le compte (annulée, échouée), et de celle qui a été exécutée
  ecartes?: string[];
  executes?: string[];
  // Facturiers que la documentation du service annonce, avec le genre de facture : la liste de la banque passe
  // avant, celle-ci sert quand la banque ne la donne pas
  facturiers?: Facturier[];
}

// echeance : l'heure (Date.now()) à laquelle la réponse doit partir vers le canal. Tous les appels du tour se
// partagent le temps qui reste, pour que le canal reçoive toujours une réponse avant son délai
export interface Acces { profil: ProfilBanque; cle: string; trace: string; telephone: string; appeler?: typeof fetch; echeance?: number }

const ECRITURES = new Set<Appel>(['preparer', 'modifier', 'confirmer', 'annuler']);
export const numeroLocal = (numero: string) => numero.replace(/\D/g, '').slice(-9);

function lire(objet: unknown, noms: string[] = []): unknown {
  for (const nom of noms) {
    const valeur = nom.split('.').reduce<unknown>((o, cle) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[cle] : undefined), objet);
    if (valeur !== undefined && valeur !== null) return valeur;
  }
  return undefined;
}

// En dessous, un appel n'a aucune chance d'aboutir : on dit tout de suite que la banque ne répond pas
const TEMPS_MINIMAL = 150;
// Une lecture qui échoue vite (réseau coupé, banque saturée) est refaite une fois, s'il reste de quoi attendre
const TEMPS_POUR_REESSAYER = 1200;
const passagere = (statut: number) => statut === 429 || statut >= 500;

export function banqueApi({ profil: p, cle, trace, telephone, appeler = fetch, echeance }: Acces): Banque {
  const moi = numeroLocal(telephone);
  const champ = (objet: unknown, nom: string) => lire(objet, p.champs[nom]);
  // Un montant peut venir écrit (« 506 747 », « 1 000,50 ») : espaces retirés, virgule décimale
  const nombre = (objet: unknown, nom: string) => { const v = champ(objet, nom); return v === undefined ? Number.NaN : Number(String(v).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')); };
  const texte = (objet: unknown, nom: string) => String(champ(objet, nom) ?? '');
  const liste = (objet: unknown): unknown[] => (Array.isArray(objet) ? objet : (champ(objet, 'liste') as unknown[]) || []);

  const reste = () => Math.min(p.delai_ms, echeance === undefined ? p.delai_ms : echeance - Date.now());
  async function envoyer(adresse: string, ecrit: boolean, corps: object): Promise<Response> {
    const temps = reste();
    if (temps < TEMPS_MINIMAL) throw new Error('banque : délai du canal atteint');
    return appeler(adresse, {
      method: ecrit ? 'POST' : 'GET',
      headers: { [p.entetes.cle]: cle, [p.entetes.trace]: trace, accept: 'application/json', ...(ecrit ? { 'content-type': 'application/json' } : {}) },
      ...(ecrit ? { body: JSON.stringify(corps) } : {}),
      signal: AbortSignal.timeout(temps),
    });
  }
  // Une lecture faite une fois par tour : le compte sert au titulaire et au solde, et une banque lente ou en panne
  // n'est pas attendue deux fois pour la même chose. Une écriture change le compte : les lectures sont alors refaites
  type Reponse = { ok: boolean; statut: number; donnees: unknown };
  const lu = async (r: Response): Promise<Reponse> => ({ ok: r.ok, statut: r.status, donnees: await r.json().catch(() => ({})) });
  const lectures = new Map<string, Promise<Reponse>>();
  async function lecture(adresse: string): Promise<Reponse> {
    try {
      const reponse = await envoyer(adresse, false, {});
      if (!passagere(reponse.status) || reste() < TEMPS_POUR_REESSAYER) return lu(reponse);
    } catch (panne) {
      if ((panne as Error)?.name === 'TimeoutError' || reste() < TEMPS_POUR_REESSAYER) throw panne;
    }
    return lu(await envoyer(adresse, false, {}));
  }

  async function appel(nom: Appel, valeurs: Record<string, string | number> = {}, corps: object = {}) {
    const chemin = p.chemins[nom].replace(/\{(\w+)\}/g, (_, champ: string) => encodeURIComponent(String(valeurs[champ] ?? '')));
    const adresse = `${p.base}/${chemin}`;
    const ecrit = ECRITURES.has(nom);
    if (ecrit) lectures.clear();
    else if (!lectures.has(adresse)) lectures.set(adresse, lecture(adresse));
    const { ok, statut, donnees } = ecrit ? await lu(await envoyer(adresse, true, corps)) : await lectures.get(adresse)!;
    if (ok) return { donnees, refus: null };
    const code = String(champ(donnees, 'code') ?? statut);
    if (!p.refus[code]) throw new Error(`banque : ${code}`);
    return { donnees, refus: p.refus[code] };
  }

  const compte = async () => (await appel('compte', { phone: moi })).donnees;
  const contact = (o: unknown): Contact => {
    const nom = texte(o, 'nom');
    return { id: numeroLocal(texte(o, 'telephone')), nom, alias: [nom.split(' ')[0].toLowerCase()], telephone: numeroLocal(texte(o, 'telephone')), type: 'mobile' };
  };
  const mouvement = (o: unknown): Mouvement => {
    const type = texte(o, 'type');
    // Sans sens donné, une opération qui ne part pas de ce compte y est entrée
    const depuis = numeroLocal(texte(o, 'depuis'));
    const entre = texte(o, 'sens') ? p.entrant.includes(texte(o, 'sens').toLowerCase()) : Boolean(depuis) && depuis !== moi;
    const genre = type === p.types.credit ? 'credit' : type === p.types.facture ? 'facture' : entre ? 'recu' : 'envoi';
    const autre = entre ? texte(o, 'depuis') : texte(o, 'telephone');
    return { date: texte(o, 'date').slice(0, 10), type: genre, montant: Math.abs(nombre(o, 'montant')), nom: texte(o, 'nom') || texte(o, 'facture_de') || autre };
  };
  const corpsDe = (d: Demande) => ({ type: p.types[d.intention], from: moi, amount: d.montant,
    ...(d.intention === 'facture' ? { biller: d.facture } : d.intention === 'retrait' ? {} : { to: numeroLocal(d.telephone) }) });
  // Un facturier de la banque : un code seul, ou un objet qui le porte ; son genre vient de la liste du profil
  const facturier = (o: unknown): Facturier | null => {
    const code = typeof o === 'string' ? o : texte(o, 'facturier');
    return code ? { code, type: p.facturiers?.find((f) => f.code === code)?.type || '' } : null;
  };
  const preparation = (donnees: unknown, refus: Refus | null, demande: Demande, id?: string): Preparation => {
    if (refus) return { ok: false, refus };
    const frais = Number.isFinite(nombre(donnees, 'frais')) ? nombre(donnees, 'frais') : 0;
    const total = Number.isFinite(nombre(donnees, 'total')) ? nombre(donnees, 'total') : demande.montant + frais;
    return { ok: true, id: texte(donnees, 'id') || id || '', frais, total };
  };

  const dejaExecutee = async (id: string) => {
    const operations = liste((await appel('historique', { phone: moi })).donnees);
    return operations.some((o) => texte(o, 'id') === id && (p.executes || []).includes(texte(o, 'statut')));
  };

  return {
    // Les lectures du tour partent ensemble dès son début : une banque lente ne fait plus attendre leur somme
    prechauffer(avecCarnet: boolean) {
      appel('compte', { phone: moi }).catch(() => {});
      if (avecCarnet) appel('beneficiaires', { phone: moi, q: '' }).catch(() => {});
    },
    aujourdhui: async () => new Date().toISOString().slice(0, 10),
    async client() {
      const nom = texte(await compte(), 'titulaire');
      return { nom, prenom: nom.split(' ')[0], telephone: moi, compte: moi };
    },
    carnet: async () => liste((await appel('beneficiaires', { phone: moi, q: '' })).donnees).map(contact),
    solde: async () => nombre(await compte(), 'solde'),
    // Une opération annulée ou échouée n'a rien fait sur le compte : elle n'est pas dans l'historique dit
    historique: async () => liste((await appel('historique', { phone: moi })).donnees).filter((o) => !(p.ecartes || []).includes(texte(o, 'statut'))).map(mouvement),
    bareme: async () => null,
    frais: async (montant) => nombre((await appel('frais', { amount: montant })).donnees, 'frais'),
    plafond: async () => p.plafond,
    factures: async () => [],
    async facturiers() {
      const lus = p.chemins.facturiers ? await appel('facturiers').then((r) => liste(r.donnees), () => []) : [];
      const venus = lus.map(facturier).filter((f): f is Facturier => Boolean(f));
      return venus.length ? venus : p.facturiers || [];
    },
    async preparer(demande) {
      const { donnees, refus } = await appel('preparer', {}, corpsDe(demande));
      return preparation(donnees, refus, demande);
    },
    async modifier(id, demande) {
      const { amount, to } = corpsDe(demande) as { amount: number; to?: string };
      const { donnees, refus } = await appel('modifier', { id }, { amount, ...(to ? { to } : {}) });
      return preparation(donnees, refus, demande, id);
    },
    async confirmer(id) {
      let reponse;
      try {
        reponse = await appel('confirmer', { id });
      } catch (panne) {
        // La confirmation est partie mais sa réponse s'est perdue (délai, réseau) : la banque a peut-être exécuté.
        // On relit l'historique avant de dire quoi que ce soit, pour ne jamais faire payer deux fois
        const faite = await dejaExecutee(id);
        if (!faite) throw panne;
        return { ok: true, reference: id, solde: nombre(await compte(), 'solde') };
      }
      const { donnees, refus } = reponse;
      if (refus) return { ok: false, refus };
      const solde = Number.isFinite(nombre(donnees, 'solde')) ? nombre(donnees, 'solde') : nombre(await compte(), 'solde');
      return { ok: true, reference: texte(donnees, 'reference') || id, solde };
    },
    async annuler(id) { await appel('annuler', { id }); },
  };
}
