// La langue choisie par un client, retrouvée sur tous les canaux : choisie une fois sur l'USSD, elle vaut aussi pour
// l'application mobile et l'assistant. Avec elle, les seuls mots que le client a appris à Mayem (« retiens »,
// core/habitudes.ts), pour lui seul. Rien d'autre, rattaché à l'empreinte du numéro de téléphone : jamais le numéro
// en clair. En mémoire ici ; un hébergeur peut fournir un autre stockage qui respecte le même contrat.

import type { Habitude } from '../core/habitudes.ts';

export interface Preferences {
  lire(numero: string): Promise<string | null>;
  ecrire(numero: string, langue: string): Promise<void>;
  // Un hébergeur qui ne les garde pas laisse les mots appris à la session en cours
  lireHabitudes?(numero: string): Promise<Habitude[]>;
  ecrireHabitudes?(numero: string, habitudes: Habitude[]): Promise<void>;
}

// Les 9 derniers chiffres : « +237 677 12 34 56 » et « 677123456 » sont le même client
export const numeroNormal = (numero: string) => numero.replace(/\D/g, '').slice(-9);

// Un numéro n'a que neuf chiffres utiles : une empreinte sans secret se retrouverait en essayant le milliard de numéros.
// Avec le sel de l'hébergeur (une clé secrète, jamais dans le dépôt), l'empreinte est un HMAC qu'on ne peut pas remonter
export async function empreinteNumero(numero: string, sel = ''): Promise<string> {
  const message = new TextEncoder().encode(`mayem-langue:${numeroNormal(numero)}`);
  const octets = sel
    ? await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', new TextEncoder().encode(sel), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), message)
    : await crypto.subtle.digest('SHA-256', message);
  return [...new Uint8Array(octets)].map((o) => o.toString(16).padStart(2, '0')).join('');
}

export const numeroValable = (numero: string) => numeroNormal(numero).length === 9;

export function preferencesEnMemoire(sel = ''): Preferences {
  const empreinte = (numero: string) => empreinteNumero(numero, sel);
  const langues = new Map<string, string>();
  const habitudes = new Map<string, Habitude[]>();
  return {
    async lireHabitudes(numero) {
      return numeroValable(numero) ? habitudes.get(await empreinte(numero)) ?? [] : [];
    },
    async ecrireHabitudes(numero, liste) {
      if (numeroValable(numero)) habitudes.set(await empreinte(numero), liste);
    },
    async lire(numero) {
      return numeroNormal(numero).length === 9 ? langues.get(await empreinte(numero)) ?? null : null;
    },
    async ecrire(numero, langue) {
      if (numeroNormal(numero).length === 9) langues.set(await empreinte(numero), langue);
    },
  };
}
