// Assemble la petite extension « Assistant Mayem » dans dist-assistant/ : son manifeste, son fond, le script de
// l'assistant servi en ligne et les icônes. À charger dans Chrome : chrome://extensions, mode développeur, « Charger
// l'extension non empaquetée », dossier dist-assistant.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { racine } from './langues.js';

const sortie = racine + 'dist-assistant/';
rmSync(sortie, { recursive: true, force: true });
mkdirSync(sortie + 'icones', { recursive: true });
cpSync(racine + 'hebergement/assistant-extension/', sortie, { recursive: true });
cpSync(racine + 'hebergement/passerelle/assistant.js', sortie + 'assistant.js');
for (const taille of [16, 32, 48, 128]) cpSync(`${racine}icones/${taille}.png`, `${sortie}icones/${taille}.png`);
console.log(`Extension prête : ${sortie}`);
