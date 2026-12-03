// La voix de Mayem au téléphone : une réponse validée se dit en morceaux enregistrés, coupés à ses cases, et chaque
// valeur est lue telle quelle. Le kit des locuteurs reçoit exactement les morceaux que Mayem dira, et aucune phrase
// d'un test à l'aveugle n'est donnée à lire pour l'apprentissage.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { creerReponses } from '../service/reponses.ts';
import { aEnregistrer, pieces } from '../service/voix.ts';
import { lireCsv } from '../tools/csv.js';
import { voixAEnregistrer } from '../tools/voix-a-enregistrer.js';

test('une phrase se coupe à ses cases ; la ponctuation qui suit une case reste à la phrase d\'avant', () => {
  assert.deepEqual(pieces('Bonjour {name}. Que voulez-vous faire ?'), [{ texte: 'Bonjour' }, { case: 'name' }, { texte: 'Que voulez-vous faire ?' }]);
  assert.deepEqual(aEnregistrer('RF001', 'Bonjour {name}. Que voulez-vous faire ?'), [
    { fichier: 'RF001-1', texte: 'Bonjour', avant: null, apres: 'name' },
    { fichier: 'RF001-2', texte: 'Que voulez-vous faire ?', avant: 'name', apres: null },
  ]);
  assert.deepEqual(aEnregistrer('R2', '{amount} envoyés à {name}.').map((m) => [m.texte, m.avant, m.apres]), [['envoyés à', 'amount', 'name']]);
  assert.deepEqual(aEnregistrer('R3', '{amount} {fee}.'), [], 'rien à dire hors des valeurs : rien à enregistrer');
  assert.deepEqual(aEnregistrer('R4', 'Je n\'ai pas compris.'), [{ fichier: 'R4-1', texte: 'Je n\'ai pas compris.', avant: null, apres: null }]);
});

test('le modèle à enregistrer : explication validée, puis version voix, puis traduction validée du même français', () => {
  const pack = { langue: 'xx', glossaire: [], phrases: [
    { fr: 'Bonjour {name}.', cible: 'CIBLE-CORPUS {name}.', valide: true },
    { fr: 'Au revoir.', cible: 'CIBLE-NON-VALIDEE', valide: false },
  ] };
  const modeles = [{ ref: 'R1', fr: 'Bonjour {name}.' }, { ref: 'R2', fr: 'Au revoir.' }, { ref: 'R3', fr: 'Bonjour {name}.' }];
  const explications = [{ ref: 'T1', terme: 'frais', explication_fr: 'Les frais.', exemple: '' }];
  const reponses = creerReponses(modeles, explications, pack, [{ ref: 'R3', canal: 'voix', cible: 'CIBLE-VOIX {name}.' }], new Map([['T1', 'CIBLE-EXPLICATION']]));
  assert.equal(reponses.modele('R1', 'xx', 'voix'), 'CIBLE-CORPUS {name}.');
  assert.equal(reponses.modele('R3', 'xx', 'voix'), 'CIBLE-VOIX {name}.', 'la version voix passe avant le corpus');
  assert.equal(reponses.modele('R3', 'xx', 'ussd'), 'CIBLE-CORPUS {name}.', 'la version voix ne sert qu\'au téléphone');
  assert.equal(reponses.modele('T1', 'xx', 'voix'), 'CIBLE-EXPLICATION');
  assert.equal(reponses.modele('R2', 'xx', 'voix'), null, 'une traduction non validée ne s\'enregistre pas');
  assert.equal(reponses.modele('R1', 'fr', 'voix'), null);
  assert.equal(reponses.modele('INCONNUE', 'xx', 'voix'), null);
});

test('le kit du bulu : chaque morceau est dans la phrase validée, chaque fichier est unique, aucune phrase du test à lire', () => {
  const { phrases, formulations } = voixAEnregistrer('bum');
  const morceaux = phrases.flatMap((p) => p.morceaux);
  assert.ok(morceaux.length > 100, `${morceaux.length} morceaux`);
  for (const p of phrases) {
    if (!p.modele) assert.equal(p.morceaux.length, 0, `${p.ref} : sans traduction validée, rien à enregistrer`);
    for (const m of p.morceaux) assert.ok(p.modele.includes(m.texte), `${m.fichier} : « ${m.texte} » hors de la phrase validée`);
  }
  assert.equal(new Set(morceaux.map((m) => m.fichier)).size, morceaux.length, 'un nom de fichier par morceau');
  assert.ok(phrases.some((p) => p.groupe === 'Menu vocal') && phrases.some((p) => p.groupe.startsWith('Explication')));
  const finale = new URL('../packs/bum/finale/', import.meta.url);
  const aLAveugle = ['test-recu.csv', 'test-recu-2.csv'].filter((f) => existsSync(new URL(f, finale)))
    .flatMap((f) => lireCsv(readFileSync(new URL(f, finale), 'utf8')).map((l) => l.texte.trim().toLowerCase()));
  const lues = new Set(formulations.map((f) => f.texte.trim().toLowerCase()));
  assert.deepEqual(aLAveugle.filter((t) => lues.has(t)), [], 'une phrase d\'un test à l\'aveugle n\'est jamais lue pour l\'apprentissage');
});

test('une réponse se joue en voix validées et en valeurs lues ; un seul morceau sans voix, et rien n\'est joint', async () => {
  const { audioDe, valeursDe } = await import('../service/voix.ts');
  const modele = (ref) => ({ R1: 'Bonjour {name}. Que voulez-vous faire ?', R2: 'Total : {amount}.' })[ref] ?? null;
  const voix = new Map([['R1-1', { fichier: 'R1-1', texte: 'Bonjour', audio: 'R1-1.webm' }], ['R1-2', { fichier: 'R1-2', texte: 'Que voulez-vous faire ?', audio: 'R1-2.webm' }],
    ['R2-1', { fichier: 'R2-1', texte: 'Total', audio: 'R2-1.webm' }]]);
  assert.deepEqual(valeursDe('Total : {amount}.', 'Total : 5 050 FCFA.'), ['5 050 FCFA']);
  assert.equal(valeursDe('Total : {amount}.', 'Autre chose'), null);
  const rendus = [{ ref: 'R1', texte: 'Bonjour Paul. Que voulez-vous faire ?', traduit: true }, { ref: 'R2', texte: 'Total : 5 050 FCFA.', traduit: true }];
  assert.deepEqual(audioDe(rendus, modele, voix, 'https://mayem.test'), [
    { url: 'https://mayem.test/voix/R1-1.webm' }, { say: 'Paul' }, { url: 'https://mayem.test/voix/R1-2.webm' },
    { url: 'https://mayem.test/voix/R2-1.webm' }, { say: '5 050 FCFA' },
  ]);
  assert.equal(audioDe([{ ...rendus[0], traduit: false }], modele, voix, 'https://mayem.test'), null, 'une ligne restée en français');
  const sansUne = new Map(voix);
  sansUne.delete('R1-2');
  assert.equal(audioDe(rendus, modele, sansUne, 'https://mayem.test'), null, 'un morceau sans voix');
  const autreTexte = new Map(voix).set('R2-1', { fichier: 'R2-1', texte: 'Ancien texte', audio: 'R2-1.webm' });
  assert.equal(audioDe(rendus, modele, autreTexte, 'https://mayem.test'), null, 'une voix enregistrée sur un texte qui a changé');
});

test('serveur vocal : en langue nationale l\'accueil se joue avec les voix des locuteurs ; en français et sur l\'USSD, rien', async () => {
  const { creerPasserelle } = await import('../service/passerelle.ts');
  const { banqueDistante } = await import('../fixtures/services/banque-distante.js');
  const { chargerContexte } = await import('../tools/conversation.js');
  const { banqueSimulee } = await import('../service/banque.ts');
  const lireJson = (chemin) => JSON.parse(readFileSync(new URL(chemin, import.meta.url), 'utf8'));
  const profil = lireJson('../profiles/safinum.json');
  const pack = lireJson('../packs/bum/pack.json');
  const ctx = chargerContexte('bum', banqueSimulee(lireJson('../service/banque-essai.json')));
  const banque = banqueDistante({ cle: 'sbx_essai_fictive' });
  const appeler = (url, init) => banque.traiter(new Request(String(url).replace(profil.middleware.banque.base, 'http://banque.test/api/v1'), init));
  const passerelle = creerPasserelle({ ctx, pack, profil, appeler, cleBanque: 'sbx_essai_fictive' });
  const tour = async (canal, langue, texte) => (await (await passerelle.traiter(new Request('https://mayem.test/v1/middleware', { method: 'POST', body: JSON.stringify({
    trace_id: `t-${canal}-${langue}`, team_id: 'mayem', channel: canal, session_id: `s-${canal}-${langue}`, phone: canal === 'ivr' && langue === 'fr' ? '237690000002' : '237690000001',
    language: langue, input: { type: canal === 'ivr' ? 'dtmf' : 'menu', text: texte }, constraints: { max_chars: 400, charset: 'utf8', timeout_ms: 8000 },
  }) }))).json()).response;
  const appel = await tour('ivr', 'bum', '');
  assert.ok(appel.audio?.length >= 6, 'l\'accueil et les cinq choix du menu vocal');
  assert.ok(appel.audio.every((p) => p.url?.startsWith('https://mayem.test/voix/')), JSON.stringify(appel.audio));
  assert.equal(typeof appel.text, 'string', 'le texte reste, c\'est lui que le jury lit');
  assert.equal((await tour('ivr', 'fr', '')).audio, undefined, 'en français, la synthèse lit le texte');
  assert.equal((await tour('ussd', 'bum', '*123#')).audio, undefined, 'l\'USSD ne parle pas');
});
