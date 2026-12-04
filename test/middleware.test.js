// Mayem en couche intermédiaire, joué contre une copie locale de la passerelle des canaux et de l'API bancaire du bac
// à sable (fixtures/services/banque-distante.js) : contrat de réponse, intentions standard, identifiant du tour sur
// chaque appel bancaire, opération confirmée au tour suivant seulement, scénarios du jury. Données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { banqueSimulee } from '../service/banque.ts';
import { ajuster, horsGsm7, septets } from '../service/gsm7.ts';
import { creerPasserelle } from '../service/passerelle.ts';
import { banqueDistante } from '../fixtures/services/banque-distante.js';
import { chargerContexte } from '../tools/conversation.js';

const lire = (chemin) => JSON.parse(readFileSync(new URL(chemin, import.meta.url), 'utf8'));
const pack = lire('../packs/bum/pack.json');
const profil = lire('../profiles/safinum.json');
const CLE = 'sbx_essai_fictive';
const INTENTIONS = ['BALANCE_INQUIRY', 'TRANSFER', 'FEE_INQUIRY', 'TRANSACTION_HISTORY', 'AIRTIME_PURCHASE', 'BILL_PAYMENT', 'CONFIRM',
  'CANCEL', 'CORRECTION', 'CLARIFICATION_NEEDED', 'TERM_EXPLANATION', 'LANGUAGE_SWITCH', 'UNKNOWN'];
const CONTRAINTES = {
  ussd: { max_chars: 182, charset: 'gsm7', mode: 'menu', timeout_ms: 3000 },
  mobile: { max_chars: 1000, charset: 'utf8', mode: 'free', timeout_ms: 10000 },
  web: { max_chars: 2000, charset: 'utf8', mode: 'free', timeout_ms: 10000 },
  sms: { max_chars: 459, charset: 'gsm7', mode: 'free', timeout_ms: 10000 },
  ivr: { max_chars: 400, charset: 'utf8', mode: 'voice', timeout_ms: 8000 },
};

function conforme(r, contraintes) {
  assert.equal(typeof r.response.text, 'string');
  assert.equal(typeof r.response.end_session, 'boolean');
  assert.ok(Array.isArray(r.response.options));
  assert.ok(INTENTIONS.includes(r.interpretation.intent), `intention hors liste : ${r.interpretation.intent}`);
  assert.ok(Object.values(profil.middleware.statuts).includes(r.transaction.status));
  assert.ok(septets(r.response.text) <= contraintes.max_chars, `${septets(r.response.text)} septets`);
  assert.doesNotMatch(r.response.text, /[A-Z]{3,}_[A-Z]{3,}/, 'un code d\'erreur de la banque n\'est jamais montré');
}

function monter({ appeler } = {}) {
  const banque = banqueDistante({ cle: CLE });
  const base = profil.middleware.banque.base;
  const adresses = [];
  const versBanque = appeler || (async (url, init) => {
    adresses.push(String(url));
    return banque.traiter(new Request(String(url).replace(base, 'http://banque.test/api/v1'), init));
  });
  const ctx = chargerContexte('bum', banqueSimulee(lire('../service/banque-essai.json')));
  const passerelle = creerPasserelle({ ctx, pack, profil, appeler: versBanque, cleBanque: CLE });
  let n = 0;
  // Un tour de la passerelle des canaux : un nouvel identifiant à chaque tour, comme la leur
  async function tour(texte, { canal = 'web', langue = 'fr', telephone = '237690000001', type } = {}) {
    const trace = `trace-${++n}`;
    const corps = {
      trace_id: trace, team_id: 'mayem', channel: canal, session_id: `session-${canal}`, phone: telephone, language: langue,
      input: { type: type || (canal === 'ussd' ? 'menu' : 'text'), text: texte, ussd_text: texte }, constraints: CONTRAINTES[canal],
      bank_api: { base_url: 'https://ailleurs.example/api/v1' },
    };
    const reponse = await passerelle.traiter(new Request('http://mayem.test/v1/middleware', { method: 'POST', body: JSON.stringify(corps) }));
    assert.equal(reponse.status, 200);
    const r = await reponse.json();
    conforme(r, CONTRAINTES[canal]);
    return { ...r, trace, appels: banque.appels.filter((a) => a.trace === trace) };
  }
  return { tour, banque, adresses, ctx };
}

const appelle = (r, methode, chemin) => r.appels.some((a) => a.methode === methode && (chemin instanceof RegExp ? chemin.test(a.chemin) : a.chemin === chemin));

test('longueurs USSD comptées en septets ; lettres hors de l\'alphabet GSM-7 repérées ; un écran trop long perd ses dernières lignes', () => {
  assert.equal(septets('Total : 5 €'), 12, '« € » compte pour deux');
  assert.deepEqual(horsGsm7('Mbôlô, Ça va ?'), ['ô']);
  assert.equal(ajuster('première\ndeuxième\ntroisième', 18), 'première\ndeuxième');
  assert.equal(ajuster('une ligne trop longue', 5), 'une ligne trop longue', 'la première ligne n\'est jamais coupée');
});

test('écriture sur l\'USSD : signes typographiques remplacés, lettres de la langue comme les locuteurs l\'ont décidé, sur l\'USSD seulement', async () => {
  const { versGsm7 } = await import('../service/gsm7.ts');
  assert.equal(versGsm7('L’opération… « ok »'), 'L\'opération... " ok "', 'apostrophe, points, guillemets et espaces insécables');
  assert.equal(versGsm7('abc', new Map([['b', 'x']])), 'axc');
  assert.equal(versGsm7('ab\nb', new Map([['b', 'x']]), new Set(['b'])), 'ax\nb', 'un texte gardé garde ses lettres');
  const { tour, ctx } = monter();
  const decision = ctx.gsm7;
  assert.ok(decision.size > 0, 'la décision des locuteurs est chargée (finale/gsm7.csv)');
  ctx.gsm7 = new Map();
  const sansDecision = await tour('mebal môé', { canal: 'ussd', langue: 'bum' });
  assert.ok(horsGsm7(sansDecision.response.text).length > 0, 'sans décision des locuteurs, les lettres restent telles que validées');
  ctx.gsm7 = decision;
  assert.deepEqual(horsGsm7((await tour('mebal môé', { canal: 'ussd', langue: 'bum' })).response.text), []);
  assert.ok(horsGsm7((await tour('mebal môé', { canal: 'web', langue: 'bum' })).response.text).length > 0, 'sur le web, rien ne change');
  profil.middleware.garder_accents = true;
  try {
    assert.ok(horsGsm7((await tour('mebal môé', { canal: 'ussd', langue: 'bum' })).response.text).length > 0, 'garder_accents : les accents reviennent');
  } finally { delete profil.middleware.garder_accents; }
});

test('consultation du solde : intention standard, réponse dans la langue, appel bancaire avec la clé et l\'identifiant du tour', async () => {
  const { tour, adresses } = monter();
  const fr = await tour('Quel est mon solde ?');
  assert.equal(fr.interpretation.intent, 'BALANCE_INQUIRY');
  assert.match(fr.response.text, /85 000 FCFA/);
  assert.ok(appelle(fr, 'GET', 'accounts/690000001'));
  assert.ok(fr.appels.every((a) => a.cle), 'la clé de l\'équipe sur chaque appel');
  const bulu = await tour('mebal môé', { langue: 'bum', telephone: '237690000001' });
  assert.equal(bulu.interpretation.language, 'bum');
  assert.doesNotMatch(bulu.response.text, /Votre solde/);
  assert.ok(adresses.every((a) => a.startsWith(profil.middleware.banque.base)), 'la clé ne part que vers la banque du profil, jamais vers l\'adresse reçue');
});

test('transfert en deux tours : préparé au récapitulatif sans rien débiter, confirmé au tour suivant avec un autre identifiant', async () => {
  const { tour, banque } = monter();
  const recap = await tour('Envoie 5 000 à Pierre');
  assert.equal(recap.interpretation.intent, 'TRANSFER');
  assert.equal(recap.transaction.status, 'pending');
  assert.deepEqual(recap.interpretation.parameters, { amount: 5000, currency: 'XAF', beneficiary: 'Pierre Owona', fee: 50, total: 5050 });
  assert.ok(appelle(recap, 'POST', 'transactions'));
  assert.match(recap.response.text, /5 050 FCFA/, 'frais et total de la banque du service');
  assert.equal(banque.solde(), 85000, 'rien n\'est débité au récapitulatif');
  const fait = await tour('oui');
  assert.equal(fait.interpretation.intent, 'CONFIRM');
  assert.equal(fait.transaction.status, 'confirmed');
  assert.ok(appelle(fait, 'POST', `transactions/${recap.transaction.id}/confirm`));
  const op = banque.operations.get(recap.transaction.id);
  assert.notEqual(op.confirmeeAvec, op.creeeAvec, 'jamais confirmée dans le tour qui l\'a créée');
  assert.equal(banque.solde(), 85000 - 5050);
});

test('jamais de confirmation dans le tour qui prépare, même si la phrase dit « oui »', async () => {
  const { tour, banque } = monter();
  const r = await tour('Envoie 5 000 à Pierre, oui je confirme');
  assert.ok(!appelle(r, 'POST', /\/confirm$/));
  assert.notEqual(r.transaction.status, 'confirmed');
  assert.equal(banque.solde(), 85000);
});

test('correction avant confirmation : la même opération est corrigée à la banque, puis confirmée', async () => {
  const { tour, banque } = monter();
  const recap = await tour('Envoie 5 000 à Pierre');
  const corrige = await tour('Non, pas 5 000, 10 000');
  assert.equal(corrige.interpretation.intent, 'CORRECTION');
  assert.ok(appelle(corrige, 'POST', `transactions/${recap.transaction.id}/update`));
  assert.equal(corrige.transaction.id, recap.transaction.id);
  assert.equal(corrige.interpretation.parameters.total, 10150);
  assert.equal((await tour('oui')).interpretation.intent, 'CONFIRM');
  assert.equal(banque.solde(), 85000 - 10150);
});

test('demande ambiguë : une question, aucune opération créée ; homonymes proposés plutôt que choisis', async () => {
  const { tour } = monter();
  const r = await tour('Envoie 5 000');
  assert.equal(r.interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.ok(!appelle(r, 'POST', 'transactions'));
  assert.equal(r.transaction.status, 'none');
  const homonymes = await tour('Envoie 2 000 à Paul', { telephone: '237690000001' });
  assert.equal(homonymes.interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.match(homonymes.response.text, /Paul Mbarga[\s\S]*Paul Essomba/);
});

test('solde insuffisant : l\'opération est demandée à la banque, son refus est expliqué, sans code', async () => {
  const { tour } = monter();
  const r = await tour('Envoie 100 000 à Marie');
  assert.equal(r.interpretation.intent, 'TRANSFER');
  assert.ok(appelle(r, 'POST', 'transactions'));
  assert.equal(r.transaction.status, 'none');
  assert.match(r.response.text, /85 000 FCFA[\s\S]*100 400 FCFA/);
});

test('changement de langue : le choix de la personne vaut tant que la passerelle ne change pas de langue ; l\'opération est gardée', async () => {
  const { tour } = monter();
  const recap = await tour('Envoie 2 000 à Pierre', { langue: 'bum' });
  assert.equal(recap.interpretation.language, 'bum');
  const fr = await tour('Parle-moi en français', { langue: 'bum' });
  assert.equal(fr.interpretation.intent, 'LANGUAGE_SWITCH');
  assert.equal(fr.interpretation.language, 'fr');
  assert.equal(fr.transaction.status, 'pending');
  const fait = await tour('oui', { langue: 'bum' });
  assert.equal(fait.interpretation.language, 'fr');
  assert.equal(fait.interpretation.intent, 'CONFIRM');
});

test('parcours multicanal : commencé dans l\'application, retrouvé à l\'appel USSD, confirmé sur l\'USSD avec le même numéro', async () => {
  const { tour, banque } = monter();
  const recap = await tour('Envoie 5 000 à Pierre', { canal: 'mobile' });
  const appel = await tour('', { canal: 'ussd' });
  assert.equal(appel.transaction.status, 'pending');
  assert.match(appel.response.text, /5 000 FCFA/, 'l\'opération en attente revient à l\'écran');
  const fait = await tour('1', { canal: 'ussd' });
  assert.equal(fait.interpretation.intent, 'CONFIRM');
  assert.equal(banque.operations.get(recap.transaction.id).status, 'completed');
});

test('USSD : le menu à l\'appel, une touche du menu devient la demande', async () => {
  const { tour } = monter();
  const accueil = await tour('', { canal: 'ussd', telephone: '237690000001' });
  assert.match(accueil.response.text, /\n1\. [\s\S]*\n7\. /);
  assert.equal(accueil.response.options.length, 7, 'les mêmes choix, rendus comme options');
  assert.equal(accueil.appels.length, 0, 'l\'accueil ne dépend pas de la banque');
  assert.match((await tour('*123#', { canal: 'ussd' })).response.text, /\n7\. /, 'le code court ouvre la session');
  const solde = await tour('1', { canal: 'ussd' });
  assert.equal(solde.interpretation.intent, 'BALANCE_INQUIRY');
  assert.match(solde.response.text, /85 000 FCFA/);
});

test('frais et historique : la banque du service est interrogée, avec sa grille', async () => {
  const { tour } = monter();
  const frais = await tour('Quels sont les frais pour envoyer 25 001 ?');
  assert.equal(frais.interpretation.intent, 'FEE_INQUIRY');
  assert.ok(appelle(frais, 'GET', 'fees'));
  assert.match(frais.response.text, /400 FCFA[\s\S]*25 401 FCFA/);
  const historique = await tour('Mes dernières opérations');
  assert.equal(historique.interpretation.intent, 'TRANSACTION_HISTORY');
  assert.ok(appelle(historique, 'GET', /^accounts\/690000001\/transactions/));
  assert.match(historique.response.text, /15 000 FCFA/);
});

test('terminologie : l\'explication validée du terme, dans la langue', async () => {
  const { tour, ctx } = monter();
  const r = await tour('C\'est quoi les frais ?', { langue: 'bum' });
  assert.equal(r.interpretation.intent, 'TERM_EXPLANATION');
  assert.equal(r.response.text, ctx.reponses.rendre({ ref: 'E02' }, 'bum', 'web').texte);
});

test('une opération abandonnée est annulée à la banque : rien ne reste en attente', async () => {
  const { tour, banque } = monter();
  const recap = await tour('Envoie 5 000 à Pierre');
  const solde = await tour('Quel est mon solde ?');
  assert.equal(solde.interpretation.intent, 'BALANCE_INQUIRY');
  assert.ok(appelle(solde, 'POST', `transactions/${recap.transaction.id}/cancel`));
  assert.equal(banque.operations.get(recap.transaction.id).status, 'cancelled');
  const autre = await tour('Envoie 5 000 à Pierre');
  const non = await tour('non');
  assert.equal(non.interpretation.intent, 'CANCEL');
  assert.equal(banque.operations.get(autre.transaction.id).status, 'cancelled');
});

test('langue d\'une demande : les mots propres à une seule langue ; dans le doute, aucun avis', async () => {
  const { langueProbable } = await import('../core/langue-probable.ts');
  const v = new Map([['fr', new Set(['envoie', 'argent', 'operation', 'oui'])], ['qaa', new Set(['zorba', 'kelim', 'operation'])]]);
  assert.equal(langueProbable('Envoie de l\'argent', v), 'fr');
  assert.equal(langueProbable('zorba kelim 5 000', v), 'qaa');
  assert.equal(langueProbable('opération', v), null, 'un mot commun aux deux langues ne dit rien');
  assert.equal(langueProbable('zorba oui', v), null, 'autant d\'un côté que de l\'autre');
  assert.equal(langueProbable('oui', v, { minimum: 2, sansAutre: true }), null, 'en cours de conversation, un mot isolé ne suffit pas');
  assert.equal(langueProbable('Envoie à Zorba', v, { ignorer: new Set(['zorba']) }), 'fr', 'un nom de contact n\'a pas de langue');
});

test('sans langue donnée par la passerelle : reconnue aux mots de la demande, gardée malgré un « oui » glissé', async () => {
  const { tour } = monter();
  const bulu = await tour('mebal môé', { langue: null });
  assert.equal(bulu.interpretation.language, 'bum');
  assert.doesNotMatch(bulu.response.text, /Votre solde/);
  const recap = await tour('lôm pierre 5 000', { langue: null });
  assert.equal(recap.interpretation.language, 'bum');
  const fait = await tour('oui', { langue: null });
  assert.equal(fait.interpretation.intent, 'CONFIRM');
  assert.equal(fait.interpretation.language, 'bum', 'un « oui » en français ne change pas la langue de la conversation');
  const autre = monter();
  const fr = await autre.tour('Quel est mon solde ?', { langue: null });
  assert.equal(fr.interpretation.language, 'fr');
  assert.match(fr.response.text, /Votre solde est de 85 000 FCFA/);
});

test('USSD sans langue donnée, numéro jamais vu : l\'écran de choix, puis le menu dans la langue choisie', async () => {
  const { tour } = monter();
  const choix = await tour('', { canal: 'ussd', langue: null, telephone: '237690000001' });
  assert.equal(choix.interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.match(choix.response.text, /\n1\. Francais\n2\. Bulu$/, 'sur un canal à l\'alphabet limité, « ç » s\'écrit comme les locuteurs l\'ont décidé');
  const menu = await tour('2', { canal: 'ussd', langue: null });
  assert.equal(menu.interpretation.intent, 'LANGUAGE_SWITCH');
  assert.equal(menu.interpretation.language, 'bum');
  const solde = await tour('1', { canal: 'ussd', langue: null });
  assert.equal(solde.interpretation.intent, 'BALANCE_INQUIRY');
  assert.equal(solde.interpretation.language, 'bum');
});

test('comme en ligne : données embarquées sans nom de traducteur, conversation relue d\'un stockage à chaque tour', async () => {
  const { donneesEnLigne } = await import('../tools/deployer-passerelle.js');
  const { contexteDepuis } = await import('../service/contexte.ts');
  const { creerMiddleware } = await import('../service/middleware.ts');
  const donnees = JSON.parse(JSON.stringify(await donneesEnLigne('profiles/safinum.json')));
  assert.ok(donnees.contexte.pack.phrases.every((p) => !p.traduit_par || /^Mayem-\d+$/.test(p.traduit_par)), 'pack public : des codes, jamais des noms');
  const banque = banqueDistante({ cle: CLE });
  const base = profil.middleware.banque.base;
  // Comme l'objet durable : l'état n'existe qu'écrit, et relu tel quel au tour suivant
  const stockage = new Map();
  const etats = { lire: async (cle) => (stockage.has(cle) ? JSON.parse(stockage.get(cle)) : undefined), ecrire: async (cle, etat) => { stockage.set(cle, JSON.stringify(etat)); } };
  const tourDeCanal = creerMiddleware({
    ctx: contexteDepuis(donnees.contexte, null), profil: donnees.profil.middleware, cle: CLE, langueParDefaut: donnees.profil.langue,
    langues: donnees.langues, menu: donnees.profil.ussd.menu, preferences: { lire: async () => null, ecrire: async () => {} }, noter: () => {}, etats,
    appeler: async (url, init) => banque.traiter(new Request(String(url).replace(base, 'http://banque.test/api/v1'), init)),
  });
  let n = 0;
  const tour = async (texte) => {
    const corps = { trace_id: `en-ligne-${++n}`, channel: 'web', phone: '237690000001', language: 'fr', input: { text: texte }, constraints: CONTRAINTES.web };
    const r = await (await tourDeCanal(new Request('http://mayem.test/v1/middleware', { method: 'POST', body: JSON.stringify(corps) }))).json();
    conforme(r, CONTRAINTES.web);
    return r;
  };
  await tour('Envoie 5 000 à Pierre');
  assert.equal((await tour('Non, pas 5 000, 10 000')).interpretation.intent, 'CORRECTION');
  assert.equal((await tour('oui')).interpretation.intent, 'CONFIRM');
  assert.equal(banque.solde(), 85000 - 10150);
  assert.doesNotMatch([...stockage.keys(), ...stockage.values()].join(' '), /690000001/, 'le numéro de la personne n\'est jamais gardé en clair');
});

test('banque injoignable ou tour mal formé : toujours une réponse valide, rien d\'exécuté', async () => {
  const { tour } = monter({ appeler: async () => { throw new Error('connexion refusée'); } });
  const r = await tour('Quel est mon solde ?');
  assert.equal(r.transaction.status, 'none');
  assert.match(r.response.text, /Le service ne répond pas/);
  const { ctx } = monter();
  const passerelle = creerPasserelle({ ctx, pack, profil, appeler: async () => new Response('{}'), cleBanque: CLE });
  const mal = await (await passerelle.traiter(new Request('http://mayem.test/v1/middleware', { method: 'POST', body: 'pas du json' }))).json();
  conforme(mal, CONTRAINTES.web);
  assert.equal(mal.interpretation.intent, 'UNKNOWN');
});

test('tout message reçoit une réponse : une intention qui ne ressort pas clairement est une demande ambiguë, une salutation salue et demande', async () => {
  const { tour } = monter();
  const bizarres = ['allo', 'euh', '?', 'asdfgh', '5000', 'je veux de l\'argent', 'mama a ne ôkon', 'aide moi', 'oui', 'non', 'répète'];
  for (const [i, texte] of bizarres.entries()) {
    const r = await tour(texte, { langue: null, telephone: `23769100${1000 + i}` });
    assert.ok(r.response.text.trim(), `« ${texte} » sans réponse`);
    assert.equal(r.interpretation.intent, 'CLARIFICATION_NEEDED', texte);
    assert.equal(r.transaction.status, 'none', texte);
  }
  for (const texte of ['bonjour', 'Mbolo']) {
    const r = await tour(texte, { langue: null, telephone: '237691002000' });
    assert.equal(r.interpretation.intent, 'UNKNOWN', 'une salutation est hors des demandes bancaires');
    assert.ok(r.response.text.includes('\n') || /\?/.test(r.response.text), 'saluer puis demander ce que la personne veut');
  }
  const r = await tour('quel temps fait-il', { langue: 'fr' });
  assert.match(r.response.text, /Je n'ai pas compris votre demande[^]*Vous pouvez consulter votre solde/);
});

test('banque injoignable : comprendre ne dépend pas d\'elle ; une demande floue reçoit sa question, une salutation son accueil sans nom', async () => {
  const { tour } = monter({ appeler: async () => { throw new Error('connexion refusée'); } });
  const floue = await tour('euh', { langue: 'fr' });
  assert.equal(floue.interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.match(floue.response.text, /Je n'ai pas compris/);
  const salut = await tour('bonjour', { langue: 'fr', telephone: '237691002001' });
  assert.equal(salut.interpretation.intent, 'UNKNOWN');
  assert.equal(salut.response.text, 'Bonjour\nDites ou tapez ce que vous voulez faire.');
});

test('nom de langue seul : « french », « fulasi » dans une phrase demandent le français', async () => {
  const { tour } = monter();
  for (const [i, texte] of ['french', 'ma komo ke fulasi'].entries()) {
    const r = await tour(texte, { langue: 'bum', telephone: `23769200${1000 + i}` });
    assert.equal(r.interpretation.intent, 'LANGUAGE_SWITCH', texte);
    assert.equal(r.interpretation.language, 'fr', texte);
  }
});

test('en français, une demande comprise dans la langue nationale y fait passer et l\'opération continue ; un « oui » ne la fait pas quitter', async () => {
  const { tour } = monter();
  const telephone = '237692002000';
  const debut = await tour('Je veux envoyer de l\'argent', { langue: 'fr', telephone });
  assert.equal(debut.interpretation.language, 'fr');
  const bulu = await tour('Me komo lom moné', { langue: 'fr', telephone });
  assert.equal(bulu.interpretation.language, 'bum');
  assert.equal(bulu.interpretation.intent, 'CLARIFICATION_NEEDED', 'le montant manque toujours');
  const oui = await tour('oui', { langue: 'fr', telephone });
  assert.equal(oui.interpretation.language, 'bum');
});

test('« retiens » : un mot inconnu prend l\'intention comprise ensuite, pour ce numéro seulement ; « oublie » l\'efface', async () => {
  const { tour } = monter();
  const moi = { langue: 'bum', telephone: '237692003000' };
  const phrase = 'Ma komo yem ntanya me bili';
  assert.equal((await tour(phrase, moi)).interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.equal((await tour('solde', moi)).interpretation.intent, 'BALANCE_INQUIRY');
  const appris = await tour('retiens', moi);
  assert.match(appris.response.text, /« ntanya »/);
  assert.ok(!/\d/.test(appris.response.text));
  assert.equal((await tour(phrase, moi)).interpretation.intent, 'BALANCE_INQUIRY');
  assert.equal((await tour(phrase, { ...moi, telephone: '237692003001' })).interpretation.intent, 'CLARIFICATION_NEEDED', 'jamais pour un autre numéro');
  await tour('oublie', moi);
  assert.equal((await tour(phrase, moi)).interpretation.intent, 'CLARIFICATION_NEEDED');
});

test('« retiens que X » : seul un mot inconnu s\'apprend, jamais un mot du vocabulaire validé ni un nom du carnet', async () => {
  const { tour } = monter();
  const moi = { langue: 'bum', telephone: '237692004000' };
  await tour('Me komo lom moné', moi);
  assert.match((await tour('non, retiens que mom', moi)).response.text, /« mom »/);
  await tour('annuler', moi);
  const envoi = await tour('ma komo mom mone', moi);
  assert.equal(envoi.interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.equal(envoi.transaction.status, 'none', 'un mot appris ne fait rien exécuter : il ouvre la même opération, qui attend son récapitulatif');
  for (const texte of ['retiens que solde', 'retiens que Pierre']) assert.match((await tour(texte, moi)).response.text, /Je ne sais pas quel mot retenir/, texte);
  assert.equal((await tour('retiens', { langue: 'bum', telephone: '237692004001' })).interpretation.intent, 'CLARIFICATION_NEEDED', 'rien à retenir');
});

test('demande d\'explication : le terme nommé d\'abord est celui qu\'on demande, un terme seul demande ce qu\'il veut dire', async () => {
  const { tour } = monter();
  const plafond = await tour('C\'est quoi le plafond du transfert ?');
  assert.equal(plafond.interpretation.intent, 'TERM_EXPLANATION');
  assert.match(plafond.response.text, /la plus grande que l'on peut envoyer/, 'le plafond, pas le transfert');
  const frais = await tour('Explique-moi les frais d\'une opération');
  assert.match(frais.response.text, /^Les frais|frais/i);
  assert.doesNotMatch(frais.response.text, /Une opération est/, 'les frais, pas l\'opération');
  const seul = await tour('Plafond ?');
  assert.equal(seul.interpretation.intent, 'TERM_EXPLANATION');
  assert.match(seul.response.text, /la plus grande que l'on peut envoyer/);
});

// Le scénario « correction » : un envoi au récapitulatif, puis la personne change le montant ou le bénéficiaire
async function auRecapitulatif(options = {}) {
  const m = monter();
  const recap = await m.tour(options.langue === 'bum' ? 'Me komo lom 5000 be Pierre' : 'Envoie 5 000 à Pierre', options);
  assert.equal(recap.transaction.status, 'pending');
  return { ...m, id: recap.transaction.id };
}

test('à « montant ou bénéficiaire ? », le mot seul répond à la question : ce n\'est pas une demande d\'explication', async () => {
  const { tour, id } = await auRecapitulatif();
  assert.match((await tour('je me suis trompé')).response.text, /le montant ou le bénéficiaire/);
  const q = await tour('bénéficiaire');
  assert.match(q.response.text, /À qui voulez-vous envoyer/);
  const recap = await tour('Marie');
  assert.equal(recap.transaction.id, id);
  assert.equal(recap.interpretation.parameters.beneficiary, 'Marie Abena');

  const autre = await auRecapitulatif();
  await autre.tour('je me suis trompé');
  assert.match((await autre.tour('le montant')).response.text, /Combien voulez-vous envoyer/);
  assert.equal((await autre.tour('3000')).interpretation.parameters.amount, 3000);
});

test('correction sans nouvelle valeur : la valeur nommée est demandée, sinon l\'une ou l\'autre ; tour déclaré CORRECTION, même opération', async () => {
  const cas = [['je veux changer le montant', /Combien voulez-vous envoyer/, '10000', { amount: 10000, beneficiary: 'Pierre Owona' }],
    ['modifie le bénéficiaire', /À qui voulez-vous envoyer/, 'Marie', { amount: 5000, beneficiary: 'Marie Abena' }],
    ['change de bénéficiaire', /À qui voulez-vous envoyer/, 'Marie', { amount: 5000, beneficiary: 'Marie Abena' }],
    ['je me suis trompé', /le montant ou le bénéficiaire/, '3000', { amount: 3000, beneficiary: 'Pierre Owona' }],
    ['corriger', /le montant ou le bénéficiaire/, 'Marie', { amount: 5000, beneficiary: 'Marie Abena' }]];
  for (const [demande, question, valeur, attendu] of cas) {
    const { tour, id } = await auRecapitulatif();
    const q = await tour(demande);
    assert.equal(q.interpretation.intent, 'CORRECTION', demande);
    assert.match(q.response.text, question, demande);
    assert.equal(q.transaction.status, 'pending', `${demande} : rien n'est annulé`);
    const recap = await tour(valeur);
    assert.equal(recap.transaction.id, id, `${demande} : la même opération est corrigée`);
    for (const [cle, v] of Object.entries(attendu)) assert.equal(recap.interpretation.parameters[cle], v, `${demande} : ${cle}`);
    const fait = await tour('oui');
    assert.equal(fait.transaction.status, 'confirmed');
    assert.equal(fait.interpretation.parameters.amount, attendu.amount);
  }
});

test('au récapitulatif : 3 modifie le bénéficiaire, 4 le montant ; « non, 10 000 » corrige, « n\'envoie pas » n\'exécute rien', async () => {
  let m = await auRecapitulatif();
  assert.match((await m.tour('oui', {})).response.text, /Pierre Owona/);
  m = await auRecapitulatif();
  const avant = await m.tour('répète');
  assert.match(avant.response.text, /Pour modifier le bénéficiaire, tapez 3\. Pour modifier le montant, tapez 4\./);
  assert.match((await m.tour('3')).response.text, /À qui voulez-vous envoyer/);
  assert.equal((await m.tour('Jean')).interpretation.parameters.beneficiary, 'Jean Bekono');
  assert.match((await m.tour('4')).response.text, /Combien voulez-vous envoyer/);
  assert.equal((await m.tour('2000')).interpretation.parameters.amount, 2000);
  m = await auRecapitulatif();
  const non = await m.tour('non, 10000');
  assert.equal(non.interpretation.intent, 'CORRECTION');
  assert.equal(non.interpretation.parameters.amount, 10000);
  m = await auRecapitulatif();
  const refus = await m.tour('n\'envoie pas 10 000');
  assert.notEqual(refus.transaction.status, 'confirmed');
  assert.ok(!appelle(refus, 'POST', /confirm/), 'rien n\'est confirmé à la banque');
});

test('en langue nationale : chaque façon validée de corriger est comprise au récapitulatif ; « Owé » confirme, « Ma kôlo » annule', async () => {
  const lignes = readFileSync(new URL('../packs/bum/finale/formulations.csv', import.meta.url), 'utf8').split(/\r?\n/)
    .filter((l) => /^[^,]+,corriger,/.test(l)).map((l) => l.split(',').slice(3, -2).join(',').replace(/^"|"$/g, ''));
  const plusieursMots = [...new Set(lignes)].filter((t) => t.split(/\s+/).length > 1);
  assert.ok(plusieursMots.length > 80);
  for (const texte of plusieursMots) {
    const { tour } = await auRecapitulatif({ langue: 'bum' });
    const r = await tour(texte, { langue: 'bum' });
    assert.equal(r.interpretation.intent, 'CORRECTION', texte);
    assert.equal(r.transaction.status, 'pending', texte);
  }
  let m = await auRecapitulatif({ langue: 'bum' });
  assert.equal((await m.tour('Owé', { langue: 'bum' })).transaction.status, 'confirmed');
  m = await auRecapitulatif({ langue: 'bum' });
  assert.equal((await m.tour('Ma kôlo', { langue: 'bum' })).interpretation.intent, 'CANCEL');
});

test('expliquer un mot au récapitulatif répond et garde l\'opération ; sur l\'USSD, « 3. Modifier » tient dans l\'écran', async () => {
  const { tour } = await auRecapitulatif();
  const explication = await tour('c\'est quoi le bénéficiaire ?');
  assert.equal(explication.interpretation.intent, 'TERM_EXPLANATION');
  assert.equal(explication.transaction.status, 'pending');
  assert.equal((await tour('oui')).transaction.status, 'confirmed');
  const ussd = monter();
  const ecran = await ussd.tour('Envoie 15000 à Paul Essomba', { canal: 'ussd' });
  assert.match(ecran.response.text, /\n3\. Modifier$/);
  assert.match((await ussd.tour('3', { canal: 'ussd' })).response.text, /le montant ou le bénéficiaire/);
});

test('écran d\'application à traduire (mobile, web) : toutes les clés, traductions validées seulement, emplacements et longueurs gardés, aucun appel bancaire', async () => {
  const { tour, banque, ctx } = monter();
  const strings = {
    'nav.home': { text: 'Accueil', context: 'Onglet', max_chars: 12 },
    'nav.history': { text: 'Historique', context: 'Onglet', max_chars: 12 },
    'common.cancel': { text: 'Annuler', context: 'Bouton', max_chars: 20 },
    'home.balance_label': { text: 'Solde disponible', context: 'Libellé', max_chars: null },
    'shell.greeting': { text: 'Bonjour {name}', context: 'En-tête', max_chars: null },
    'home.see_all': { text: 'Tout voir', context: 'Lien', max_chars: 20 },
  };
  const passerelle = creerPasserelle({ ctx, pack, profil, appeler: async () => { throw new Error('aucun appel bancaire'); }, cleBanque: CLE });
  const demander = async (language) => (await passerelle.traiter(new Request('http://mayem.test/v1/middleware', { method: 'POST',
    body: JSON.stringify({ trace_id: 't', team_id: 'mayem', channel: 'mobile', type: 'ui_translation', session_id: 's', phone: '237692005000', language, source_language: 'fr', screen: 'home', strings, constraints: { max_chars: null, charset: 'utf8', mode: 'ui_translation', timeout_ms: 10000 } }) }))).json();
  const r = await demander('bum');
  assert.equal(r.language, 'bum');
  assert.deepEqual(Object.keys(r.strings).sort(), Object.keys(strings).sort());
  // Validées : phrases du pack, termes du glossaire, traductions d'écran signées des locuteurs
  const valides = new Map([...pack.phrases.filter((p) => p.valide && p.cible).map((p) => [p.cible, p.fr]),
    ...pack.glossaire.map((t) => [t.cible.split('/')[0].trim(), t.terme]), ...(ctx.ecrans || []).map((e) => [e.cible, e.fr])]);
  for (const [cle, texte] of Object.entries(r.strings)) {
    assert.ok(texte === strings[cle].text || valides.has(texte), `${cle} : traduction validée ou français`);
    assert.equal((texte.match(/\{[a-z_]+\}/g) || []).join(), (strings[cle].text.match(/\{[a-z_]+\}/g) || []).join(), cle);
    if (strings[cle].max_chars) assert.ok([...texte].length <= strings[cle].max_chars, cle);
  }
  assert.notEqual(r.strings['common.cancel'], 'Annuler');
  assert.notEqual(r.strings['home.balance_label'], 'Solde disponible');
  const autre = await demander('dua');
  assert.equal(autre.language, 'fr', 'une langue que Mayem ne porte pas : le français, déclaré tel');
  assert.equal(autre.strings['common.cancel'], 'Annuler');
  assert.equal((await demander(null)).language, 'bum', 'sans langue : celle du profil');
  assert.equal(banque.appels.length, 0);
  void tour;
});

test('écran d\'application reconnu à ses textes : avant confirmation « Total débité » se dit « total à débiter » ; une traduction d\'écran signée passe en premier si elle tient', async () => {
  const { ctx } = monter();
  const terme = (fr) => pack.glossaire.find((t) => t.terme.split('/').map((f) => f.trim()).includes(fr)).cible.split('/')[0].trim().toLowerCase();
  const passerelle = (c) => creerPasserelle({ ctx: c, pack, profil, appeler: async () => { throw new Error('aucun appel bancaire'); }, cleBanque: CLE });
  const ecran = async (c, strings) => (await (await passerelle(c).traiter(new Request('http://mayem.test/v1/middleware', { method: 'POST',
    body: JSON.stringify({ trace_id: 't', team_id: 'mayem', channel: 'web', type: 'ui_translation', session_id: 's', phone: '237692006000', language: 'bum', strings }) }))).json()).strings;
  const releve = await ecran(ctx, { total: { text: 'Total débité' }, ok: { text: 'Confirmer' } });
  assert.equal(releve.total.toLowerCase(), terme('total à débiter'), 'avant confirmation : rien n\'est encore retiré');
  const recu = await ecran(ctx, { total: { text: 'Total débité' }, fin: { text: 'Terminer' } });
  assert.equal(recu.total.toLowerCase(), terme('total débité'), 'après confirmation : le terme fidèle');
  const signee = pack.phrases.find((p) => p.valide && p.cible && p.cible.length <= 10).cible;
  const avecEcrans = { ...ctx, ecrans: [{ fr: 'Tout voir', cible: signee }, { fr: 'Historique', cible: 'une traduction bien trop longue pour un onglet' }] };
  const r = await ecran(avecEcrans, { voir: { text: 'Tout voir', max_chars: 20 }, onglet: { text: 'Historique', max_chars: 12 } });
  assert.equal(r.voir, signee);
  assert.equal(r.onglet, 'Historique', 'trop long pour la place : le français');
});

test('retrait : une vraie opération de la banque (withdrawal), récapitulatif avec ses frais, confirmée au tour suivant, déclarée TRANSFER', async () => {
  const { tour } = monter();
  const q = await tour('retrait');
  assert.equal(q.interpretation.intent, 'CLARIFICATION_NEEDED', 'le montant manque');
  const recap = await tour('10000');
  assert.equal(recap.interpretation.intent, 'TRANSFER');
  assert.equal(recap.transaction.status, 'pending');
  assert.ok(appelle(recap, 'POST', 'transactions'));
  assert.match(recap.response.text, /10 000 FCFA[\s\S]*150 FCFA[\s\S]*10 150 FCFA/);
  const fait = await tour('oui');
  assert.equal(fait.transaction.status, 'confirmed');
  assert.ok(appelle(fait, 'POST', /^transactions\/[\w-]+\/confirm$/));
  assert.match(fait.response.text, /Retrait de 10 000 FCFA effectué/);
});

test('facture : facturiers de la banque (GET billers), choix par numéro, montant, frais de la banque, puis confirmation', async () => {
  const { tour, banque } = monter();
  const liste = await tour('je veux payer une facture');
  assert.ok(appelle(liste, 'GET', 'billers'));
  assert.match(liste.response.text, /1\. ENEO[\s\S]*2\. CAMWATER/);
  assert.match((await tour('1')).response.text, /Entrez le montant/);
  const recap = await tour('15000');
  assert.equal(recap.interpretation.intent, 'BILL_PAYMENT');
  assert.match(recap.response.text, /ENEO[\s\S]*15 000 FCFA[\s\S]*100 FCFA[\s\S]*15 100 FCFA/);
  assert.equal([...banque.operations.values()].at(-1).biller, 'ENEO');
  assert.equal((await tour('oui')).transaction.status, 'confirmed');
  const courant = monter();
  await courant.tour('payer ma facture d\'électricité');
  assert.match((await courant.tour('5000')).response.text, /ENEO/, 'le genre de facture dit trouve son facturier');
});

test('un refus de la banque au format du bac à sable (error en texte) est un refus expliqué, jamais une panne', async () => {
  const { tour } = monter();
  const r = await tour('Envoie 400 000 à Pierre');
  assert.doesNotMatch(r.response.text, /ne répond pas/);
  assert.match(r.response.text, /insuffisant/);
});

test('USSD : un nouvel appel après un appel interrompu repart de l\'accueil, et l\'opération laissée en attente est annulée à la banque', async () => {
  const { tour, banque } = monter();
  const recap = await tour('Envoie 5 000 à Pierre', { canal: 'ussd' });
  assert.equal(recap.transaction.status, 'pending');
  const accueil = await tour('*123#', { canal: 'ussd' });
  assert.match(accueil.response.text, /\n7\. /);
  assert.equal(accueil.transaction.status, 'none');
  assert.equal(banque.operations.get(recap.transaction.id).status, 'cancelled');
  const flou = await tour('euh quoi', { canal: 'ussd' });
  assert.match(flou.response.text, /\n1\. [\s\S]*\n7\. /, 'une demande sans suite ramène aux choix de la banque');
});

test('SMS : sans session, le contexte suit le numéro ; trois segments au plus, alphabet GSM-7', async () => {
  const { tour } = monter();
  const recap = await tour('Envoie 5 000 à Pierre', { canal: 'sms' });
  assert.equal(recap.transaction.status, 'pending');
  assert.ok(septets(recap.response.text) <= 459);
  assert.equal((await tour('oui', { canal: 'sms' })).transaction.status, 'confirmed');
});

test('serveur vocal : l\'appel décroche sur le menu dit, une touche choisit, la parole renvoie aux touches', async () => {
  const { tour } = monter();
  const accueil = await tour('', { canal: 'ivr', type: 'dtmf' });
  assert.match(accueil.response.text, /tapez 1[\s\S]*tapez 5/);
  assert.doesNotMatch(accueil.response.text, /^\d\. /m, 'pas de liste numérotée à lire');
  assert.equal((await tour('1', { canal: 'ivr', type: 'dtmf' })).interpretation.intent, 'BALANCE_INQUIRY');
  const parole = await tour(null, { canal: 'ivr', type: 'audio' });
  assert.equal(parole.interpretation.intent, 'CLARIFICATION_NEEDED');
  assert.match(parole.response.text, /tapez 1/);
});

test('serveur vocal : un montant et un numéro se tapent chiffre par chiffre, chacun redit sans appel à la banque ; dièse termine, étoile efface', async () => {
  const { tour } = monter();
  const touche = (t) => tour(t, { canal: 'ivr', type: 'dtmf' });
  await touche('');
  assert.match((await touche('2')).response.text, /Combien[\s\S]*montant, suivi de la touche dièse/);
  await touche('9');
  assert.match((await touche('*')).response.text, /Combien/, 'étoile efface ce qui est tapé et redemande');
  for (const t of '5000') {
    const r = await touche(t);
    assert.equal(r.response.text, t, 'chaque chiffre est redit');
    assert.equal(r.appels.length, 0, 'aucun appel à la banque pendant la saisie');
  }
  assert.match((await touche('#')).response.text, /5 000 FCFA[\s\S]*numéro, suivi de la touche dièse/);
  let recap;
  for (const t of '677123456') recap = await touche(t);
  assert.equal(recap.transaction.status, 'pending', 'neuf chiffres font un numéro : récapitulatif');
  assert.match(recap.response.text, /5 000 FCFA à Paul Mbarga/);
  assert.equal((await touche('1')).transaction.status, 'confirmed', 'au récapitulatif, une touche reste une touche');
});

test('serveur vocal en langue nationale : la consigne du clavier sans traduction validée n\'est pas dite, rien n\'est mêlé de français', async () => {
  const { tour } = monter();
  const touche = (t) => tour(t, { canal: 'ivr', type: 'dtmf', langue: 'bum', telephone: '237690000002' });
  await touche('');
  const question = await touche('2');
  assert.doesNotMatch(question.response.text, /Combien|dièse/);
  assert.ok(question.response.audio?.length, 'la question garde ses voix enregistrées');
});

test('guichet : écran d\'application à traduire (atm), toutes les clés, place des touches respectée', async () => {
  const { ctx } = monter();
  const passerelle = creerPasserelle({ ctx, pack, profil, appeler: async () => { throw new Error('aucun appel bancaire'); }, cleBanque: CLE });
  const strings = { 'atm.menu.withdraw': { text: 'Retrait', max_chars: 18 }, 'atm.cancel': { text: 'Annuler', max_chars: 18 }, 'atm.amount': { text: 'Autre montant', max_chars: 18 } };
  const r = await (await passerelle.traiter(new Request('http://mayem.test/v1/middleware', { method: 'POST',
    body: JSON.stringify({ trace_id: 't', team_id: 'mayem', channel: 'atm', type: 'ui_translation', screen: 'atm_menu', phone: '237692007000', language: 'bum', strings }) }))).json();
  assert.equal(r.language, 'bum');
  assert.deepEqual(Object.keys(r.strings).sort(), Object.keys(strings).sort());
  for (const [cle, texte] of Object.entries(r.strings)) assert.ok([...texte].length <= 18, cle);
});

test('facture en une phrase : le facturier nommé et le montant sans devise sont repris ; un nombre seul répond au montant', async () => {
  const { tour } = monter();
  const recap = await tour('payer ma facture ENEO de 15000');
  assert.equal(recap.transaction.status, 'pending');
  assert.match(recap.response.text, /ENEO[\s\S]*15 000 FCFA[\s\S]*15 100 FCFA/);
  const autre = monter();
  await autre.tour('je veux payer une facture');
  await autre.tour('15000');
  assert.match((await autre.tour('2')).response.text, /CAMWATER[\s\S]*15 000 FCFA/);
});

test('empreinte du numéro : avec le sel de l\'hébergeur, un HMAC stable, différent de l\'empreinte sans secret', async () => {
  const { empreinteNumero } = await import('../service/preferences.ts');
  const avec = await empreinteNumero('+237 677 12 34 56', 'sel-secret');
  assert.match(avec, /^[0-9a-f]{64}$/);
  assert.equal(avec, await empreinteNumero('677123456', 'sel-secret'));
  assert.notEqual(avec, await empreinteNumero('677123456'));
  assert.notEqual(avec, await empreinteNumero('677123456', 'autre-sel'));
});

test('confirmation dont la réponse se perd : la banque a exécuté, Mayem le retrouve dans l\'historique et ne fait pas payer deux fois', async () => {
  const banque = banqueDistante({ cle: CLE });
  const base = profil.middleware.banque.base;
  let perdre = false;
  const appeler = async (url, init) => {
    const reponse = await banque.traiter(new Request(String(url).replace(base, 'http://banque.test/api/v1'), init));
    // La banque exécute, mais la réponse n'arrive jamais
    if (perdre && /\/confirm$/.test(String(url))) throw new Error('délai dépassé');
    return reponse;
  };
  const { tour } = monter({ appeler });
  const recap = await tour('Envoie 5 000 à Pierre');
  perdre = true;
  const fait = await tour('oui');
  assert.equal(fait.transaction.status, 'confirmed');
  assert.match(fait.response.text, /Pierre Owona a reçu 5 000 FCFA/);
  assert.equal(banque.operations.get(recap.transaction.id).status, 'completed');
});
