// La couche intermédiaire de Mayem en ligne (Cloudflare). Chaque tour d'une passerelle de canaux arrive ici
// (POST /v1/middleware) et part à l'objet durable du numéro, rangé sous son empreinte : la conversation en cours et la
// langue choisie y sont gardées d'un tour à l'autre, quelle que soit la machine qui reçoit la requête, jamais avec le
// numéro en clair. Les données (pack public, réponses, vocabulaires, profil) sont embarquées par
// tools/deployer-passerelle.js : aucun fichier lu, aucun nom de traducteur. La clé de l'équipe est un secret
// Cloudflare, au nom que donne le profil. Aucun journal n'est gardé en ligne.

import { DurableObject } from 'cloudflare:workers';
import donnees from './donnees.json';
import assistant from './assistant.js';
import demo from './demo.html';
import { comprendre } from '../../core/comprendre.ts';
import { contexteDepuis } from '../../service/contexte.ts';
import { creerMiddleware } from '../../service/middleware.ts';
import { empreinteNumero } from '../../service/preferences.ts';

const TAILLE_MAX = 64 * 1024;
const TOURS_PAR_NUMERO = 30;
const REQUETES_PAR_ADRESSE = 120;
// Limite par adresse IP, gardée par l'instance qui reçoit la requête : un garde-fou contre l'inondation, pas un compte exact
const parAdresse = new Map();
function tropDeRequetes(adresse) {
  const maintenant = Date.now();
  const f = parAdresse.get(adresse);
  if (!f || maintenant - f.debut > 60_000) { parAdresse.set(adresse, { debut: maintenant, n: 1 }); if (parAdresse.size > 5000) parAdresse.clear(); return false; }
  return ++f.n > REQUETES_PAR_ADRESSE;
}
const DUREE_SESSION = 5 * 60_000;
const json = (corps, statut = 200) => new Response(JSON.stringify(corps), {
  status: statut, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

// Chaque tour reçoit la banque du service décrite par le profil : le contexte n'en porte aucune. Il est préparé au
// démarrage du script, avec les mots des formulations (une première demande de deux mots les découpe) : ce travail
// compte dans le temps de démarrage, et un tour ne fait plus que comparer, bien en dessous du temps de calcul permis
const contexte = contexteDepuis(donnees.contexte, null);
comprendre('demande essai', { lexiques: contexte.lexiques, termes: contexte.termes });
const contexteEmbarque = () => contexte;

export class Conversation extends DurableObject {
  middleware() {
    const stockage = this.ctx.storage;
    const { profil } = donnees;
    this.tour ??= creerMiddleware({
      ctx: contexteEmbarque(), profil: profil.middleware, cle: this.env[profil.middleware.cle_env] || '',
      langueParDefaut: profil.langue || 'fr', langues: donnees.langues, menu: profil.ussd?.menu || [], menuVoix: profil.ivr?.menu,
      // Cet objet est celui d'un seul numéro : langue, mots appris et conversation y sont rangés sans le numéro
      preferences: {
        lire: async () => (await stockage.get('langue')) || null, ecrire: async (_, code) => { await stockage.put('langue', code); },
        lireHabitudes: async () => (await stockage.get('habitudes')) || [], ecrireHabitudes: async (_, liste) => { await stockage.put('habitudes', liste); },
      },
      etats: { lire: async () => stockage.get('etat'), ecrire: async (_, etat) => { await stockage.put('etat', etat); } },
      noter: () => {},
      sel: this.env.MAYEM_SEL || '',
    });
    return this.tour;
  }

  async fetch(requete) {
    // Au plus TOURS_PAR_NUMERO tours par minute pour un même numéro : au-delà, ce n'est plus une personne qui tape
    const maintenant = Date.now();
    if (!this.fenetre || maintenant - this.fenetre.debut > 60_000) this.fenetre = { debut: maintenant, tours: 0 };
    if (++this.fenetre.tours > TOURS_PAR_NUMERO) return json({ erreur: 'trop de demandes, réessayez dans une minute' }, 429);
    const reponse = await this.middleware()(requete);
    // La conversation ne survit pas à la session : effacée cinq minutes après le dernier tour ; seuls la langue et les
    // mots appris (« retiens », effacés par « oublie ») restent. La réponse part même si l'alarme n'a pu être posée
    await this.ctx.storage.setAlarm(Date.now() + DUREE_SESSION).catch(() => {});
    return reponse;
  }

  async alarm() {
    await this.ctx.storage.delete('etat');
  }
}

// Réponse au contrat quand la conversation elle-même est injoignable : rien n'est fait, on ne promet rien d'autre
function enPanne() {
  const { intentions, statuts } = donnees.profil.middleware;
  return {
    response: { text: contexte.reponses.rendre({ ref: 'RF140' }, 'fr').texte, end_session: true, options: [] },
    interpretation: { intent: intentions.inconnue, parameters: {}, language: 'fr' },
    transaction: { id: null, status: statuts.aucune },
  };
}

// L'assistant flottant n'appelle la couche que depuis cette adresse, ou depuis une page bancaire que le profil autorise
const autorisee = (origine, url) => origine === url.origin || (donnees.profil.assistant?.origines || []).includes(origine);
const croisement = (requete, url) => {
  const origine = requete.headers.get('origin');
  return origine && autorisee(origine, url) ? { 'access-control-allow-origin': origine, vary: 'origin' } : {};
};
const page = (corps, type) => new Response(corps, { headers: { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache',
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  ...(type === 'text/html' ? { 'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" } : {}) } });

export default {
  async fetch(requete, env) {
    const url = new URL(requete.url);
    if (requete.method === 'GET' && url.pathname === '/assistant.js') return page(assistant, 'text/javascript');
    if (requete.method === 'GET' && (url.pathname === '/demo' || url.pathname === '/')) return page(demo, 'text/html');
    if (requete.method === 'OPTIONS' && url.pathname === '/v1/middleware') {
      const entetes = croisement(requete, url);
      return new Response(null, { status: entetes['access-control-allow-origin'] ? 204 : 403,
        headers: { ...entetes, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' } });
    }
    const origine = requete.headers.get('origin');
    if (origine && !autorisee(origine, url)) return json({ erreur: 'origine non autorisée' }, 403);
    // Vérifier la banque depuis l'hébergeur : un seul appel en lecture (le compte), dont on ne rend que le code, la durée
    // et le code d'erreur ; ni le contenu ni la clé
    if (requete.method === 'GET' && url.pathname === '/sante/banque') {
      if (tropDeRequetes(requete.headers.get('cf-connecting-ip') || 'inconnue')) return json({ erreur: 'trop de demandes' }, 429);
      const { banque, cle_env } = donnees.profil.middleware;
      const tel = (url.searchParams.get('tel') || '').replace(/\D/g, '').slice(-9);
      if (tel.length !== 9) return json({ erreur: 'numéro attendu : ?tel=2376XXXXXXXX' }, 400);
      const debut = Date.now();
      try {
        const r = await fetch(`${banque.base}/${banque.chemins.compte.replace('{phone}', tel)}`, {
          headers: { [banque.entetes.cle]: env[cle_env] || '', [banque.entetes.trace]: `sante-${debut}`, accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        const corps = await r.json().catch(() => ({}));
        return json({ cle: Boolean(env[cle_env]), http: r.status, ms: Date.now() - debut, delai_mayem_ms: banque.delai_ms, erreur: typeof corps.error === 'string' ? corps.error : corps.error?.code || null });
      } catch (e) {
        return json({ cle: Boolean(env[cle_env]), http: null, ms: Date.now() - debut, delai_mayem_ms: banque.delai_ms, erreur: String(e?.name || e) });
      }
    }
    if (requete.method === 'GET' && url.pathname === '/sante') {
      return json({ service: 'Mayem', mode: 'couche intermédiaire', profil: donnees.profil.nom, pack: donnees.contexte.pack.version, langues: donnees.langues, empreinte: env.MAYEM_SEL ? 'avec secret' : 'sans secret' });
    }
    if (requete.method !== 'POST' || url.pathname !== '/v1/middleware') return json({ erreur: 'adresse inconnue' }, 404);
    if (tropDeRequetes(requete.headers.get('cf-connecting-ip') || 'inconnue')) return json({ erreur: 'trop de demandes, réessayez dans une minute' }, 429);
    const corps = await requete.text();
    if (corps.length > TAILLE_MAX) return json({ erreur: 'trop grand' }, 413);
    let telephone = '';
    let equipe = '';
    try { const tour = JSON.parse(corps); telephone = String(tour.phone || ''); equipe = String(tour.team_id || ''); } catch { /* tour mal formé : la couche répond quand même */ }
    // Seules les équipes que le profil nomme peuvent faire agir la couche (passerelle du service, assistant Mayem) ;
    // une liste vide laisse tout passer
    const equipes = donnees.profil.middleware.appelants?.equipes || [];
    if (equipes.length && !equipes.includes(equipe)) return json({ erreur: 'appelant non autorisé' }, 403);
    try {
      const objet = env.CONVERSATIONS.get(env.CONVERSATIONS.idFromName(telephone ? await empreinteNumero(telephone, env.MAYEM_SEL || '') : 'sans-numero'));
      const reponse = await objet.fetch(new Request(requete.url, { method: 'POST', body: corps, headers: { 'content-type': 'application/json' } }));
      return new Response(reponse.body, { status: reponse.status, headers: { ...Object.fromEntries(reponse.headers), ...croisement(requete, url) } });
    } catch {
      // L'objet du numéro injoignable (redémarrage, surcharge) : une réponse au contrat plutôt qu'une page d'erreur
      return json(enPanne(), 200);
    }
  },
};
