// Liste du studio de voix : ce que Mayem dit au téléphone, coupé à ses cases, puis les valeurs dites dans la langue.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listesVoix } from '../tools/voix.js';
import { voixAEnregistrer } from '../tools/voix-a-enregistrer.js';

test('le studio reçoit les morceaux que Mayem dit au téléphone, puis les chiffres, sommes et prénoms', () => {
  const liste = listesVoix().find((l) => l.langue === 'bum');
  const { phrases, valeurs } = voixAEnregistrer('bum');
  const attendus = [...phrases.flatMap((p) => p.morceaux.map((m) => m.fichier)), ...valeurs.map((v) => v.fichier)];
  assert.deepEqual(liste.phrases.map((p) => p.ref), attendus);
  assert.ok(valeurs.some((v) => v.groupe === 'chiffres') && valeurs.some((v) => v.groupe === 'sommes'));
});

test('chaque enregistrement a une référence unique et un texte à dire', () => {
  for (const liste of listesVoix()) {
    const refs = liste.phrases.map((p) => p.ref);
    assert.equal(new Set(refs).size, refs.length, liste.langue);
    for (const p of liste.phrases) {
      assert.ok(p.texte.trim(), p.ref);
      assert.doesNotMatch(p.texte, /\{[a-z_0-9]+\}/, p.ref);
    }
  }
});
