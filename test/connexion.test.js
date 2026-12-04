// Les appels de la passerelle lancée sur un poste gardent leur connexion d'un appel à l'autre, et restent conformes à
// ce que la passerelle attend de fetch : statut, en-têtes, corps, interruption. Serveur local, données fictives.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { appelerEnGardant } from '../tools/connexion.js';

function serveur(traiter) {
  const s = createServer(traiter);
  let connexions = 0;
  s.on('connection', () => connexions++);
  return new Promise((pret) => s.listen(0, '127.0.0.1', () => pret({ base: `http://127.0.0.1:${s.address().port}`, connexions: () => connexions, fermer: () => s.close() })));
}

test('deux appels espacés passent par la même connexion, statut, en-têtes et corps intacts', async () => {
  const s = await serveur((req, res) => {
    let corps = '';
    req.on('data', (m) => (corps += m));
    req.on('end', () => {
      res.writeHead(req.method === 'POST' ? 422 : 200, { 'content-type': 'application/json', 'x-cle-recue': req.headers['x-team-key'] || '' });
      res.end(JSON.stringify({ methode: req.method, corps }));
    });
  });
  const { appeler, fermer } = appelerEnGardant();
  try {
    const lu = await appeler(`${s.base}/accounts/1`, { headers: { 'X-Team-Key': 'sbx_fictive' } });
    assert.equal(lu.status, 200);
    assert.equal(lu.ok, true);
    assert.equal(lu.headers.get('x-cle-recue'), 'sbx_fictive');
    assert.deepEqual(await lu.json(), { methode: 'GET', corps: '' });
    await new Promise((r) => setTimeout(r, 300));
    const ecrit = await appeler(`${s.base}/transactions`, { method: 'POST', body: JSON.stringify({ amount: 5000 }), headers: { 'content-type': 'application/json' } });
    assert.equal(ecrit.status, 422);
    assert.equal(ecrit.ok, false);
    assert.deepEqual(await ecrit.json(), { methode: 'POST', corps: '{"amount":5000}' });
    assert.equal(s.connexions(), 1, 'une seule connexion pour les deux appels');
  } finally {
    fermer();
    s.fermer();
  }
});

test('un appel interrompu échoue au lieu d\'attendre la banque', async () => {
  const s = await serveur(() => {});
  const { appeler, fermer } = appelerEnGardant();
  try {
    const debut = Date.now();
    await assert.rejects(appeler(`${s.base}/accounts/1`, { signal: AbortSignal.timeout(150) }));
    assert.ok(Date.now() - debut < 1000);
  } finally {
    fermer();
    s.fermer();
  }
});

test('une lecture interrompue finit en arrière-plan : la connexion sert au tour suivant ; une écriture est coupée', async () => {
  const s = await serveur((req, res) => setTimeout(() => res.end('{}'), req.url === '/lent' || req.method === 'POST' ? 300 : 0));
  const { appeler, fermer } = appelerEnGardant();
  try {
    await assert.rejects(appeler(`${s.base}/lent`, { signal: AbortSignal.timeout(100) }));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await appeler(`${s.base}/vite`)).status, 200);
    assert.equal(s.connexions(), 1, 'la lecture abandonnée a gardé sa connexion');
    await assert.rejects(appeler(`${s.base}/transactions`, { method: 'POST', body: '{}', signal: AbortSignal.timeout(100) }));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal((await appeler(`${s.base}/vite`)).status, 200);
    assert.equal(s.connexions(), 2, 'l\'écriture interrompue a coupé la sienne');
  } finally {
    fermer();
    s.fermer();
  }
});
