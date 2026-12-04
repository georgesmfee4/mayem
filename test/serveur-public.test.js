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

test('derrière un tunnel, les voix jointes pointent vers l\'adresse publique, et seules les voix validées sont servies', async () => {
  const { fermer } = await lancer({ profil: 'profiles/safinum.json', port: 18789, portEssai: 18790, publique: true });
  try {
    const base = 'http://127.0.0.1:18789';
    const tour = { trace_id: 't2', team_id: 'mayem', channel: 'ivr', session_id: 's2', phone: '237690000003', language: 'bum',
      input: { type: 'dtmf', text: '' }, constraints: { max_chars: 400, charset: 'utf8', timeout_ms: 8000 } };
    const entetes = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'essai.trycloudflare.com' };
    const { response } = await (await fetch(base + '/v1/middleware', { method: 'POST', headers: entetes, body: JSON.stringify(tour) })).json();
    const premiere = response.audio?.[0]?.url;
    assert.match(premiere || '', /^https:\/\/essai\.trycloudflare\.com\/voix\/[\w-]+\.\w+$/);
    const fichier = await fetch(base + new URL(premiere).pathname);
    assert.equal(fichier.status, 200);
    assert.match(fichier.headers.get('content-type'), /^audio\//);
    for (const chemin of ['/voix/inconnu.webm', '/voix/..%2Fpack.json', '/voix/RF001-1.exe']) {
      assert.equal((await fetch(base + chemin)).status, 404, chemin);
    }
  } finally {
    fermer();
  }
});
