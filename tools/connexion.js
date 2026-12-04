// Appels sortants de la passerelle lancée sur un poste, sur des connexions gardées ouvertes. Le fetch de Node referme
// une connexion inutilisée après 4 s ; la banque du bac à sable la garde au moins 15 s, et en rouvrir une coûte plus
// d'une seconde sur une liaison lente (connexion puis chiffrement). Entre deux tours rapprochés, la même sert.
// Même forme que fetch pour ce que la passerelle en utilise : méthode, en-têtes, corps, interruption, Response.
// Une lecture abandonnée par le tour va quand même à son terme, sa réponse ignorée : couper la connexion obligerait le
// tour suivant à en rouvrir une, et à dépasser le délai à son tour. Une écriture interrompue est coupée net, comme avec
// fetch, pour ne rien faire à la banque après avoir dit que rien n'était fait.

import http from 'node:http';
import https from 'node:https';

const SANS_CORPS = new Set([204, 205, 304]);
const LECTURE_MAX_MS = 20_000;

export function appelerEnGardant() {
  const agents = { 'http:': new http.Agent({ keepAlive: true }), 'https:': new https.Agent({ keepAlive: true }) };
  const modules = { 'http:': http, 'https:': https };
  async function appeler(adresse, init = {}) {
    const url = new URL(String(adresse));
    const entetes = Object.fromEntries(new Headers(init.headers || {}));
    const corps = init.body === undefined || init.body === null ? null : Buffer.from(typeof init.body === 'string' ? init.body : new Uint8Array(await new Response(init.body).arrayBuffer()));
    if (corps) entetes['content-length'] = String(corps.length);
    const methode = init.method || 'GET';
    const lecture = methode === 'GET';
    if (init.signal?.aborted) throw init.signal.reason;
    return new Promise((reussir, echouer) => {
      const options = { method: methode, headers: entetes, agent: agents[url.protocol], ...(lecture ? {} : { signal: init.signal }) };
      if (lecture && init.signal) init.signal.addEventListener('abort', () => echouer(init.signal.reason), { once: true });
      const requete = modules[url.protocol].request(url, options, (reponse) => {
        const morceaux = [];
        reponse.on('data', (m) => morceaux.push(m));
        reponse.on('error', echouer);
        reponse.on('end', () => {
          const statut = reponse.statusCode || 502;
          const enTetes = new Headers();
          for (const [nom, valeur] of Object.entries(reponse.headers)) if (valeur !== undefined) enTetes.set(nom, Array.isArray(valeur) ? valeur.join(', ') : valeur);
          reussir(new Response(SANS_CORPS.has(statut) ? null : Buffer.concat(morceaux), { status: statut, headers: enTetes }));
        });
      });
      requete.on('error', echouer);
      if (lecture) requete.setTimeout(LECTURE_MAX_MS, () => requete.destroy(new Error('lecture trop longue')));
      requete.end(corps || undefined);
    });
  }
  return { appeler, fermer: () => Object.values(agents).forEach((a) => a.destroy()) };
}
