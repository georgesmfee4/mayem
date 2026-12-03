#!/usr/bin/env python3
"""Préparer l'écoute d'un fichier reçu du studio de voix, pour les deux personnes qui valident chaque enregistrement.

  python3 tools/ecoute_voix.py voix-<langue>-<prenom>-<date>.zip [--langue X]

À la racine, rien de suivi par git : ecoute-<langue>-<prenom>.html, une page seule qui joue chaque morceau à côté de
son texte (à ouvrir dans Chrome, ou à envoyer par WhatsApp), voix-<langue>-<prenom>-a-ecouter.xlsx, le tableur des
voix réduit aux morceaux reçus, « Enregistré par » rempli, et voix/<le zip>, là où l'import le cherche. Une fois les
deux écoutes signées : python3 tools/import_finale.py voix-<langue>-<prenom>-a-ecouter.xlsx
"""
import base64, csv, html, io, pathlib, re, shutil, sys, zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import kit_finale as kit  # noqa: E402  (même langue, mêmes données, mêmes styles de tableur)

TYPES = {'.webm': 'audio/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'}


def lire_zip(chemin):
    """Les enregistrements du zip du studio : morceau -> (prénom, type, octets)"""
    with zipfile.ZipFile(chemin) as z:
        liste = list(csv.DictReader(io.StringIO(z.read('liste.csv').decode('utf-8-sig'))))
        noms = set(z.namelist())
        return {l['ref']: (l['prenom'], TYPES.get(pathlib.Path(l['fichier']).suffix.lower(), 'audio/webm'), z.read(l['fichier']))
                for l in liste if l['fichier'] in noms and '/' not in l['fichier']}


def lignes_recues(recus):
    """Ce que Mayem dit au téléphone, réduit aux morceaux reçus, dans l'ordre du tableur des voix"""
    donnees = kit.voix_actuelles()
    lignes = [(p['ref'], p['groupe'], p['fr'], p['modele'], m) for p in donnees['phrases'] for m in p['morceaux']]
    lignes += [(v['fichier'], v['groupe'], '', v['texte'], v) for v in donnees['valeurs']]
    return [l for l in lignes if l[4]['fichier'] in recus]


def tableur(lignes, recus):
    wb = kit.Workbook()
    kit.mode_emploi(wb, f"Écouter les voix enregistrées, en {kit.LANGUE}", [
        "CE QUE VOUS FAITES",
        "Ouvrez la page d'écoute envoyée avec ce tableur. Pour chaque morceau, écoutez la voix et lisez le texte à côté.",
        "• Le texte est dit exactement, clairement, sans bruit gênant : écrivez votre nom dans « Écouté par » (ou « Écouté aussi par » "
        "si la case est déjà prise par l'autre personne).",
        "• Un mot manque, change ou s'entend mal : ne signez pas, et écrivez ce qui ne va pas dans « Commentaire ». Le morceau sera refait.",
        "• Les deux personnes qui écoutent ne sont pas celle qui a enregistré : trois noms différents par ligne.",
    ])
    ws = kit.feuille(wb, 'Voix à enregistrer', ['Réf.', 'Groupe', 'Phrase entière (français)', f'Phrase entière ({kit.LANGUE}, validée)',
                                                'À DIRE (ce morceau)', 'Comment le dire', 'Nom du fichier', 'Enregistré par',
                                                'Écouté par', 'Écouté aussi par', 'Commentaire'],
                     [8, 14, 34, 34, 34, 30, 12, 13, 13, 13, 24])
    for ref, groupe, francais, modele, m in lignes:
        ws.append([ref, groupe, francais, modele, m['texte'], m['consigne'], m['fichier'], recus[m['fichier']][0]])
    kit.mettre_en_forme(ws, [9, 10, 11])
    kit.griser(ws, [4, 5, 8])
    return wb


def carte(ref, francais, m, recu):
    _, type_audio, octets = recu
    source = f'data:{type_audio};base64,{base64.b64encode(octets).decode()}'
    return (f'<article><p class="ref">{html.escape(m["fichier"])}</p><p class="dire" lang="{kit.DOSSIER.name}">{html.escape(m["texte"])}</p>'
            f'<p class="fr">{html.escape(francais or "")}</p><p class="consigne">{html.escape(m["consigne"] or "")}</p>'
            f'<audio controls preload="none" src="{source}"></audio></article>')


def page(lignes, recus, prenom):
    cartes = '\n'.join(carte(ref, francais, m, recus[m['fichier']]) for ref, _, francais, _, m in lignes)
    return f'''<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Écoute des voix</title>
<style>
  :root {{ color-scheme: light dark; --fond: #fbf8f2; --carte: #fff; --encre: #12262c; --doux: #4b6169; --ligne: #e4dccb; }}
  @media (prefers-color-scheme: dark) {{ :root {{ --fond: #0b1d22; --carte: #12292f; --encre: #e6eef0; --doux: #9fb3b9; --ligne: #24414a; }} }}
  body {{ margin: 0; background: var(--fond); color: var(--encre); font: 16px/1.5 system-ui, sans-serif; }}
  main {{ max-width: 720px; margin: 0 auto; padding: 16px; display: grid; gap: 12px; }}
  h1 {{ font-size: 1.4rem; margin: 0; }} .chapo {{ color: var(--doux); margin: 0; }}
  article {{ background: var(--carte); border: 1px solid var(--ligne); border-radius: 12px; padding: 12px 14px; display: grid; gap: 6px; }}
  .ref {{ margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; }} .dire {{ margin: 0; font-size: 1.15rem; }}
  .fr, .consigne {{ margin: 0; color: var(--doux); font-size: 0.9rem; }} audio {{ width: 100%; }}
</style></head><body><main>
<h1>Écoute des voix ({len(lignes)} morceaux)</h1>
<p class="chapo">Voix de {html.escape(prenom)}. Écoutez chaque morceau en lisant son texte, puis signez dans le tableur, ligne par
ligne : votre nom quand c'est juste, un commentaire quand ce n'est pas le cas.</p>
{cartes}
</main></body></html>
'''


def main():
    fichiers = [a for a in sys.argv[1:] if a.endswith('.zip')]
    if not fichiers:
        sys.exit(__doc__)
    source = pathlib.Path(fichiers[0])
    recus = lire_zip(source)
    if not recus:
        sys.exit(f'{source.name} : aucun enregistrement lisible (liste.csv et fichiers du studio attendus)')
    lignes = lignes_recues(recus)
    prenom = next(iter(recus.values()))[0]
    nom = re.sub(r'[^a-z0-9]+', '-', kit.sans_accents(prenom).lower()).strip('-') or 'voix'
    sortie = kit.racine
    (sortie / f'ecoute-{kit.LANGUE}-{nom}.html').write_text(page(lignes, recus, prenom), encoding='utf-8')
    tableur(lignes, recus).save(sortie / f'voix-{kit.LANGUE}-{nom}-a-ecouter.xlsx')
    (sortie / 'voix').mkdir(exist_ok=True)
    shutil.copyfile(source, sortie / 'voix' / source.name)
    ignores = sorted(set(recus) - {l[4]['fichier'] for l in lignes})
    print(f'ecoute-{kit.LANGUE}-{nom}.html et voix-{kit.LANGUE}-{nom}-a-ecouter.xlsx : {len(lignes)} morceau(x) à écouter')
    if ignores:
        print(f'{len(ignores)} enregistrement(s) ignoré(s), plus dits au téléphone : {", ".join(ignores)}')


if __name__ == '__main__':
    main()
