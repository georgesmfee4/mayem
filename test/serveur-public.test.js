// Derrière un tunnel, la passerelle lancée sur un poste ne montre que l'adresse du contrat : le tableau de bord, qui
// affiche le journal, et les pages d'essai restent privés. L'accueil USSD n'appelle pas la banque.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lancer } from '../tools/passerelle.js';

test('en mode public, seule l\'adresse du contrat répond', async () => {
  const { fermer } = await lancer({ profil: 'profiles/safinum.json', port: 18787, portEssai: 18788, publique: true });
  try {
    const base = 'http://127.0.0.1:18787';
    for (const chemin of ['/tableau', '/essai/telephone', '/essai/application', '/sante', '/']) {
      assert.equal((await fetch(base + chemin)).status, 404, chemin);
    }
    const tour = { trace_id: 't1', team_id: 'mayem', channel: 'ussd', session_id: 's1', phone: '237690000001', language: 'fr',
      input: { type: 'menu', text: '*123#' }, constraints: { max_chars: 182, charset: 'gsm7', timeout_ms: 3000 } };
    const reponse = await fetch(base + '/v1/middleware', { method: 'POST', body: JSON.stringify(tour) });
    assert.equal(reponse.status, 200);
    assert.match((await reponse.json()).response.text, /\n1\. /, 'le menu USSD');
  } finally {
    fermer();
  }
});
