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
