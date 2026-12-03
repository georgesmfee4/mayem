#!/usr/bin/env python3
"""Voix des locuteurs en mp3, le format que les serveurs vocaux lisent partout (le serveur vocal SAFINUM écarte le webm
du studio de voix).

  python3 tools/voix_mp3.py [--langue X]   convertit les voix déjà importées (packs/<langue>/voix/) et met à jour
                                            finale/voix-recues.csv ; l'import (tools/import_finale.py) convertit les nouvelles

La conversion passe par ffmpeg, outil gratuit du poste de l'équipe, jamais distribué (winget install Gyan.FFmpeg) : dans
le PATH, installé par winget, dans ~/.mayem/ffmpeg/, ou désigné par la variable MAYEM_FFMPEG. Le son n'est que converti : rien n'est coupé ni retouché, la voix reste celle
que deux personnes ont écoutée et signée.
"""
import csv, hashlib, io, os, pathlib, shutil, subprocess, sys


def outil():
    """Le chemin de ffmpeg, ou None"""
    rangees = sorted((pathlib.Path.home() / '.mayem' / 'ffmpeg').glob('**/bin/ffmpeg*'))
    # Installé par winget (winget install Gyan.FFmpeg) : son raccourci, même si le PATH de ce terminal est plus ancien
    winget = pathlib.Path(os.environ.get('LOCALAPPDATA', '')) / 'Microsoft' / 'WinGet' / 'Links' / 'ffmpeg.exe'
    for candidat in [os.environ.get('MAYEM_FFMPEG'), shutil.which('ffmpeg'), str(winget), *map(str, rangees)]:
        if candidat and pathlib.Path(candidat).is_file():
            return candidat
    return None


def en_mp3(source, cible):
    """Une voix mono à 22 050 Hz, 64 kbit/s : largement assez pour la parole, légère pour le téléphone"""
    subprocess.run([outil(), '-hide_banner', '-loglevel', 'error', '-y', '-i', str(source), '-vn', '-ac', '1', '-ar', '22050',
                    '-b:a', '64k', str(cible)], check=True)


def empreinte(chemin):
    return hashlib.sha256(pathlib.Path(chemin).read_bytes()).hexdigest()


def convertir_pack(dossier):
    """Convertit les voix importées d'une langue qui ne sont pas encore en mp3 ; rend leur nombre"""
    chemin = dossier / 'finale' / 'voix-recues.csv'
    if not chemin.exists():
        return 0
    brut = chemin.read_bytes().decode('utf-8-sig')
    fin = '\r\n' if '\r\n' in brut[:4096] else '\n'
    lignes = list(csv.DictReader(io.StringIO(brut)))
    convertis = 0
    for ligne in lignes:
        source = dossier / 'voix' / ligne['audio']
        if source.suffix.lower() == '.mp3' or not source.exists():
            continue
        cible = source.with_suffix('.mp3')
        en_mp3(source, cible)
        source.unlink()
        ligne['audio'], ligne['empreinte'] = cible.name, empreinte(cible)
        convertis += 1
    if convertis:
        sortie = io.StringIO()
        ecrivain = csv.DictWriter(sortie, fieldnames=list(lignes[0].keys()), lineterminator=fin)
        ecrivain.writeheader()
        ecrivain.writerows(lignes)
        chemin.write_text(sortie.getvalue(), encoding='utf-8', newline='')
    return convertis


def main():
    racine = pathlib.Path(__file__).resolve().parent.parent
    presentes = sorted(p.parent.parent.name for p in (racine / 'packs').glob('*/finale/voix-recues.csv'))
    code = sys.argv[sys.argv.index('--langue') + 1] if '--langue' in sys.argv else (presentes[0] if len(presentes) == 1 else None)
    if not code:
        sys.exit(f"Langues avec des voix ({', '.join(presentes) or 'aucune'}) : ajouter --langue <code>")
    if not outil():
        sys.exit("ffmpeg introuvable : l'installer (winget install Gyan.FFmpeg), ou le désigner par la variable MAYEM_FFMPEG")
    print(f'{convertir_pack(racine / "packs" / code)} voix converties en mp3 (packs/{code}/voix/)')


if __name__ == '__main__':
    main()
