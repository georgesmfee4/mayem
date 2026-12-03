#!/usr/bin/env python3
"""Import des tableurs de la finale remplis par les locuteurs (tools/kit_finale.py les a produits).

  python3 tools/import_finale.py FICHIER.xlsx [FICHIER.xlsx …] [--langue X]
  python3 tools/import_finale.py traduction-<service>-relu-<nom>.html [autres .html ou .txt reçus]
  python3 tools/import_finale.py voix-<langue>-rempli.xlsx [--audio DOSSIER]   (enregistrements : dossier « voix » à côté)

Chaque tableur est reconnu à ses onglets :
- réponses et menus : une traduction entre dans le corpus si elle porte deux noms différents, garde exactement les
  cases {…} et les chiffres du français, et ne contredit pas le glossaire ; versions USSD, SMS et voix à part ;
- demandes, mots du dialogue, nombres : rangés pour la compréhension ; seules les lignes à deux noms serviront ;
- explications des termes : rangées ; seules les lignes à deux noms s'afficheront ;
- test à l'aveugle : rangé pour mesurer la compréhension (un seul nom suffit, ces phrases ne s'affichent jamais) ;
- scénarios du jury (kit_finale.py --jury) : quinze façons par situation et vocabulaire, rangés pour comprendre ;
  une phrase d'un test à l'aveugle est refusée ;
- collecte (kit_finale.py --collecte) : cent façons par scénario, rangées pour comprendre avec l'intention de leur
  ligne (hors sujet à part) ; la réponse du haut, corrigée ou traduite et signée de deux noms, entre au corpus ;
- termes revus (kit_finale.py --termes-revus) : après un changement de terme, la nouvelle traduction signée de deux
  noms remplace l'ancienne ; un terme abandonné (finale/termes-abandonnes.csv) est refusé partout ;
- écriture sur l'USSD des lettres absentes du téléphone (kit_finale.py --gsm7) : deux noms, lettres de l'alphabet du
  téléphone seulement, et refusée si deux phrases validées devenaient identiques ;
- voix de Mayem au téléphone (kit_finale.py --voix) : un morceau enregistré entre s'il porte trois noms différents (la
  voix et deux écoutes), si son texte est encore celui que Mayem dit, et si son fichier est là (studio de voix ou dictaphone).
Les termes déjà décidés remplacent un mot français resté dans une traduction (« facture » -> Faktur), et une
explication entre parenthèses prend la forme « (français / anglais) ». Rien n'est effacé : une case vide ne
remplace rien. Le rapport liste chaque refus, à renvoyer aux locuteurs. Ensuite : npm run pack
"""
import csv, io, json, pathlib, re, sys, unicodedata
try:
    from openpyxl import load_workbook
except ImportError:
    sys.exit("openpyxl manque. L'installer une fois : python -m pip install openpyxl")

racine = pathlib.Path(__file__).resolve().parent.parent


def choisir_langue(args):
    presentes = sorted(p.parent.parent.name for p in (racine / 'packs').glob('*/finale/reponses.csv'))
    if '--langue' in args:
        i = args.index('--langue')
        code = args[i + 1]
        del args[i:i + 2]
        return code
    if len(presentes) == 1:
        return presentes[0]
    sys.exit(f"Langues possibles ({', '.join(presentes) or 'aucune'}) : ajouter --langue <code>")


ARGS = sys.argv[1:]
DOSSIER = racine / 'packs' / choisir_langue(ARGS)
FINALE = DOSSIER / 'finale'
# Dossier des enregistrements reçus avec le tableur des voix (par défaut : « voix », à côté du tableur)
AUDIO = None
if '--audio' in ARGS:
    _i = ARGS.index('--audio')
    AUDIO = pathlib.Path(ARGS[_i + 1])
    del ARGS[_i:_i + 2]
NOM = json.load(open(DOSSIER / 'infos.json', encoding='utf-8'))['nom']

# Termes décidés par l'équipe : un mot français resté dans une traduction prend la traduction validée
ALIGNEMENTS = {'facture': 'faktur', 'factures': 'faktur', 'reçu': 'resu', 'recu': 'resu'}
# Gloses anglaises des explications entre parenthèses absentes du glossaire
ANGLAIS = {'nouveau solde': 'new balance', 'minimum': 'minimum', 'maximum': 'maximum', 'banque': 'bank', 'confirmer': 'confirm',
           'code pin': 'PIN', 'solde': 'balance', 'frais': 'fees', 'compte': 'account', 'gratuit': 'free'}
SANS_OBJET = {'', 'pas besoin', 'none'}
CASE = re.compile(r'\{[a-z_0-9]+\}')


def lire_csv(chemin):
    if not chemin.exists():
        return [], []
    lignes = list(csv.reader(io.StringIO(open(chemin, encoding='utf-8-sig', newline='').read())))
    return (lignes[0], lignes[1:]) if lignes else ([], [])


def ecrire_csv(chemin, entetes, lignes, bom=True):
    sortie = io.StringIO()
    # Les fins de ligne du fichier existant sont gardées : un import ne doit changer que les lignes touchées
    fin = '\r\n' if pathlib.Path(chemin).exists() and b'\r\n' in pathlib.Path(chemin).read_bytes()[:4096] else '\n'
    csv.writer(sortie, lineterminator=fin).writerows([entetes, *lignes])
    open(chemin, 'w', encoding='utf-8-sig' if bom else 'utf-8', newline='').write(sortie.getvalue())


def texte(valeur):
    return '' if valeur is None else str(valeur).strip()


def sans_accents(mot):
    return ''.join(c for c in unicodedata.normalize('NFD', mot.lower()) if unicodedata.category(c) != 'Mn')


def deux_noms(a, b):
    a, b = texte(a), texte(b)
    return bool(a) and bool(b) and a.lower() != b.lower()


# Glossaire : forme française -> (traduction, anglais)
def glossaire():
    entetes, lignes = lire_csv(DOSSIER / 'glossaire.csv')
    i_fr, i_en = 1, 2
    i_cible = next(i for i, e in enumerate(entetes) if 'TRADUCTION' in e.upper())
    termes = {}
    for l in lignes:
        if len(l) <= i_cible or not l[i_cible].strip():
            continue
        formes = [f.strip() for f in l[i_fr].split('/')]
        anglais = [a.strip() for a in l[i_en].split('/') if a.strip()]
        for j, f in enumerate(formes):
            cle = sans_accents(re.sub(r'\s*\([^)]*\)', '', f))
            termes.setdefault(cle, (l[i_cible].strip(), anglais[j] if j < len(anglais) else (anglais[0] if anglais else '')))
    return termes


GLOSSAIRE = glossaire()


def abandonnes():
    """Termes que l'équipe n'emploie plus (finale/termes-abandonnes.csv, décision signée de deux noms) : mot abandonné
    -> ce qui le remplace, et l'explication française entre parenthèses qui les accompagnait, retirée"""
    lignes = [l for l in lire_csv(FINALE / 'termes-abandonnes.csv')[1] if len(l) > 4 and deux_noms(l[3], l[4])]
    mots = {sans_accents(l[0]): (l[0], l[2]) for l in lignes}
    francais = sorted({re.escape(l[1].strip().lower()) for l in lignes})
    glose = re.compile(r'\s*\((?:[^()\d]*\s)?(?:' + '|'.join(francais) + r')\b[^()\d]*\)', re.IGNORECASE) if francais else None
    return mots, glose


ABANDONNES, GLOSE_RETIREE = abandonnes()


def nettoyer(ref, colonne, traduction):
    """Sans les explications retirées ; None (avec la raison au rapport) si un terme abandonné y reste"""
    if GLOSE_RETIREE:
        traduction = re.sub(r'  +', ' ', GLOSE_RETIREE.sub('', traduction)).strip()
    if ABANDONNES:
        reste = re.search(r'(?<![a-z])(' + '|'.join(map(re.escape, ABANDONNES)) + ')', sans_accents(traduction))
        if reste:
            ancien, nouveau = ABANDONNES[reste.group(1)]
            R.refus.append(f'{ref} ({colonne}) : « {ancien} » n\'est plus employé, l\'équipe a décidé : {nouveau} | {traduction}')
            return None
    return traduction


def aligner(traduction, notes):
    def remplacer(m):
        mot = m.group(0)
        nouveau = ALIGNEMENTS[sans_accents(mot) if sans_accents(mot) in ALIGNEMENTS else mot.lower()]
        notes.append(f'« {mot} » -> « {nouveau} »')
        return nouveau.capitalize() if mot[0].isupper() else nouveau
    motif = r'(?<![\w\'’])(' + '|'.join(sorted(map(re.escape, ALIGNEMENTS), key=len, reverse=True)) + r')(?![\w\'’])'
    return re.sub(motif, remplacer, traduction, flags=re.IGNORECASE)


def gloser(traduction, notes):
    """« (frais) » devient « (frais / fees) » ; une glose déjà double n'est pas touchée."""
    def remplacer(m):
        contenu = m.group(1).strip()
        # Une glose est un mot ; une somme entre parenthèses (« (10 000 F) ») n'en est pas une
        if '/' in contenu or not contenu or re.search(r'\d', contenu):
            return m.group(0)
        francais = re.sub(r'^be\s+', '', contenu, flags=re.IGNORECASE)
        cle = sans_accents(francais)
        anglais = (GLOSSAIRE.get(cle) or ('', ''))[1] or ANGLAIS.get(cle, '')
        if not anglais:
            notes.append(f'pas d\'anglais connu pour « {francais} »')
            return m.group(0)
        return f'({francais} / {anglais})'
    return re.sub(r'\(([^()]*)\)', remplacer, traduction)


def contredit(traduction):
    """« Mebal (frais) » : le mot avant une glose doit être la traduction validée de la glose."""
    for m in re.finditer(r'((?:[^\s()]+\s+){0,3})\(([^()/]*)\)', traduction):
        francais = re.sub(r'^be\s+', '', m.group(2).strip(), flags=re.IGNORECASE)
        attendu = GLOSSAIRE.get(sans_accents(francais))
        if not attendu:
            continue
        premier = sans_accents(attendu[0].split()[0])
        avant = [sans_accents(x) for x in m.group(1).split()]
        if not any(x.startswith(premier) or premier.startswith(x) for x in avant if len(x) > 2):
            return f'« {m.group(0).strip()} » : « {francais} » se dit « {attendu[0]} » (glossaire)'
    return None


def controler(francais, traduction):
    """Raison du refus, ou None"""
    if traduction.count('{') != traduction.count('}'):
        return 'accolade non fermée dans une case {…}'
    if sorted(CASE.findall(francais)) != sorted(CASE.findall(traduction)) and set(CASE.findall(francais)) == set(CASE.findall(traduction)):
        return 'une case {…} est répétée : chaque valeur doit apparaître une seule fois, comme en français'
    if sorted(CASE.findall(francais)) != sorted(CASE.findall(traduction)):
        return f'cases différentes : français {sorted(set(CASE.findall(francais)))}, traduction {sorted(set(CASE.findall(traduction)))}'
    chiffres = lambda t: sorted(re.findall(r'\d+', CASE.sub('', t)))
    if chiffres(francais) != chiffres(traduction):
        return f'chiffres différents : français {chiffres(francais)}, traduction {chiffres(traduction)}'
    if traduction.lstrip().startswith('-'):
        return 'affixe grammatical, pas une traduction de libellé'
    return contredit(traduction)


class Rapport:
    def __init__(self):
        self.entrees, self.refus, self.alignes, self.attente = [], [], [], []

    def afficher(self):
        print(f'\n{len(self.entrees)} traduction(s) importée(s).')
        for ligne in self.alignes:
            print(f'  aligné   {ligne}')
        if self.refus:
            print(f'\n{len(self.refus)} refus, à renvoyer aux locuteurs :')
            for ligne in self.refus:
                print(f'  refusé   {ligne}')
        for ligne in self.attente:
            print(f'  attente  {ligne}')


R = Rapport()


# Lignes écartées après relecture (exclusions.csv) : un contresens qu'aucun contrôle automatique ne voit. Elles ne
# reviennent que par un tableur de retours (kit_finale.py --restants, premier onglet « Retours ») : la ligne y a été
# renvoyée aux locuteurs, avec la raison, pour être refaite.
EXCLUSIONS = {l[0]: l[1] for l in lire_csv(FINALE / 'exclusions.csv')[1]}
EXCLUSIONS_ACTIVES = True
# Lignes écartées refaites par les locuteurs dans un tableur de retours, signées de deux noms : la mise de côté
# visait l'ancienne traduction, elle est levée
LEVEES = set()


def preparer(ref, colonne, francais, brute):
    """Traduction alignée et glosée, ou None si elle est refusée (le rapport dit pourquoi)"""
    if ref in EXCLUSIONS and EXCLUSIONS_ACTIVES:
        R.refus.append(f'{ref} ({colonne}) : écarté à la relecture, {EXCLUSIONS[ref]}')
        return None
    traduction = nettoyer(ref, colonne, re.sub(r'\s+', ' ', brute.replace('´', "'")).strip())
    if traduction is None:
        return None
    notes = []
    # Contrôle avant la mise en forme des gloses : « Mebal (frais) » doit être vu tel que le locuteur l'a écrit
    traduction = aligner(traduction, notes)
    raison = controler(francais, traduction)
    traduction = gloser(traduction, notes)
    if raison:
        R.refus.append(f'{ref} ({colonne}) : {raison} | {brute.strip()}')
        return None
    if ref in EXCLUSIONS:
        LEVEES.add(ref)
    if notes:
        R.alignes.append(f'{ref} ({colonne}) : {", ".join(notes)}')
    return traduction


def sources(nom):
    return {l[0]: dict(zip(e, l)) for e, ls in [lire_csv(FINALE / nom)] for l in ls}


def ajouter_corpus(phrases):
    """phrases : id -> dict (fr, cible, critique, element, valide_par). Une phrase dont le français est déjà au
    corpus n'est pas doublée ; la même id est remplacée (réimport)."""
    entetes, lignes = lire_csv(DOSSIER / 'corpus.csv')
    i = {e: n for n, e in enumerate(entetes)}
    # Une phrase du corpus qui ne vient pas de la finale n'est jamais remplacée, même si l'identifiant coïncide
    for l in lignes:
        if l[i['id']] in phrases and l[i['ecran']] != 'Finale':
            R.refus.append(f'{l[i["id"]]} : identifiant déjà pris par une phrase validée hors finale ; rien remplacé')
            phrases.pop(l[i['id']])
    existants = {l[i['fr']].strip().lower(): l for l in lignes if l[i['id']] not in phrases}
    gardees = [l for l in lignes if l[i['id']] not in phrases]
    for ref, p in phrases.items():
        deja = existants.get(p['fr'].strip().lower())
        if deja:
            if sans_accents(deja[i['cible']]) != sans_accents(p['cible']):
                R.attente.append(f'{ref} : même français que {deja[i["id"]]} déjà validé (« {deja[i["cible"]]} ») ; gardé tel quel')
            continue
        ligne = [''] * len(entetes)
        valeurs = {'id': ref, 'priorite': p.get('priorite', 'P1'), 'ecran': 'Finale', 'element': p['element'], 'critique': p['critique'],
                   'champ_fait': '1' if '{' in p['fr'] else '0', 'fr': p['fr'], 'en': '', 'cible': p['cible'],
                   'valide_par': p['valide_par'], 'valide': '1', 'consigne': ''}
        for cle, v in valeurs.items():
            ligne[i[cle]] = v
        gardees.append(ligne)
        R.entrees.append(ref)
    ecrire_csv(DOSSIER / 'corpus.csv', entetes, gardees)


def ajouter_variantes(variantes):
    entetes = ['ref', 'canal', 'cible', 'traduit_par', 'relu_par']
    _, lignes = lire_csv(FINALE / 'variantes.csv')
    cles = {(v[0], v[1]) for v in variantes}
    ecrire_csv(FINALE / 'variantes.csv', entetes, [l for l in lignes if (l[0], l[1]) not in cles] + sorted(variantes), bom=False)


def francais_de(modele):
    # Une réponse au nom de langue (« nous continuons en {langue} ») ne sert que pour la langue nationale
    return modele.replace('{langue}', NOM.lower())


def importer_reponses(wb):
    modeles = sources('reponses.csv')
    corpus, variantes = {}, []
    ws = wb['Réponses']
    for r in list(ws.iter_rows(values_only=True))[1:]:
        ref = texte(r[0])
        if ref not in modeles:
            continue
        if not deux_noms(r[13], r[14]):
            R.attente.append(f'{ref} : deux noms différents attendus (« Traduit par », « Relu par »)')
            continue
        francais = francais_de(modeles[ref]['fr'])
        valide_par = f'{texte(r[13])} / relu par {texte(r[14])}'
        complete = preparer(ref, 'complète', francais, texte(r[6])) if texte(r[6]).lower() not in SANS_OBJET else None
        if complete:
            corpus[ref] = {'fr': francais, 'cible': complete, 'critique': modeles[ref]['critique'], 'element': modeles[ref]['intention'],
                           'priorite': modeles[ref]['priorite'], 'valide_par': valide_par}
        for colonne, canal in ((7, 'ussd'), (10, 'sms'), (12, 'voix')):
            brute = texte(r[colonne])
            if brute.lower() in SANS_OBJET:
                continue
            version = preparer(ref, canal, francais, brute)
            if version and version != complete:
                variantes.append([ref, canal, version, texte(r[13]), texte(r[14])])
    return corpus, variantes


def importer_menus(wb):
    corpus = {}
    for r in list(wb['Menus'].iter_rows(values_only=True))[1:]:
        ref, francais, brute = texte(r[0]), texte(r[2]), texte(r[5])
        if not ref or brute.lower() in SANS_OBJET:
            continue
        if not deux_noms(r[7], r[8]):
            R.attente.append(f'{ref} : deux noms différents attendus')
            continue
        traduction = preparer(ref, 'menu', francais, brute)
        if traduction:
            # Identifiant propre aux menus (MU01, MG01, MV01) : les références du tableur peuvent coïncider avec le corpus
            corpus['M' + ref] = {'fr': francais, 'cible': traduction, 'critique': '0', 'element': f'menu {texte(r[1])}', 'valide_par': f'{texte(r[7])} / relu par {texte(r[8])}'}
    return corpus


def importer_courtes(wb):
    """Versions courtes de phrases déjà validées : seulement si elles diffèrent de la traduction actuelle"""
    entetes, lignes = lire_csv(DOSSIER / 'corpus.csv')
    i = {e: n for n, e in enumerate(entetes)}
    actuelles = {l[i['id']]: (l[i['fr']], l[i['cible']]) for l in lignes}
    variantes = []
    for r in list(wb['Versions courtes'].iter_rows(values_only=True))[1:]:
        ref = texte(r[0])
        if ref not in actuelles or not deux_noms(r[7], r[8]):
            continue
        francais, actuelle = actuelles[ref]
        for colonne, canal in ((3, 'ussd'), (5, 'sms')):
            brute = texte(r[colonne])
            if brute.lower() in SANS_OBJET or sans_accents(brute) == sans_accents(actuelle):
                continue
            if sans_accents(brute) == sans_accents(texte(r[2])):
                R.attente.append(f'{ref} ({canal}) : reprend l\'ancienne traduction, remplacée depuis par « {actuelle} » ; ignorée')
                continue
            version = preparer(ref, canal, francais, brute)
            if version:
                variantes.append([ref, canal, version, texte(r[7]), texte(r[8])])
    return variantes


def ranger(nom, entetes, lignes):
    ecrire_csv(FINALE / nom, entetes, lignes, bom=False)
    signees = sum(1 for l in lignes if deux_noms(l[-2], l[-1])) if 'verifie_par' in entetes or 'relu_par' in entetes else len(lignes)
    print(f'{nom} : {len(lignes)} ligne(s) rangée(s), {signees} signée(s) de deux noms')
    if signees < len(lignes):
        R.attente.append(f'{nom} : {len(lignes) - signees} ligne(s) sans deux noms différents, gardées mais pas utilisées')


def fusionner(nom, entetes, nouvelles):
    """Les lignes d'une référence reçue remplacent celles de la même référence, à leur place ; les autres restent"""
    par_ref = {}
    for l in nouvelles:
        par_ref.setdefault(l[0], []).append(l)
    gardees = []
    for l in lire_csv(FINALE / nom)[1]:
        if not l or l[0] not in par_ref:
            gardees.append(l)
        elif par_ref[l[0]]:
            gardees += par_ref[l[0]]
            par_ref[l[0]] = []
    ranger(nom, entetes, [l for l in gardees if l] + [l for reste in par_ref.values() for l in reste])


def importer_demandes(wb):
    intentions = {k: v['intention'] for k, v in sources('demandes.csv').items()}
    formulations = []
    for r in list(wb['Demandes'].iter_rows(values_only=True))[1:]:
        ref = texte(r[0])
        for n, colonne in enumerate(range(6, 11), 1):
            if texte(r[colonne]):
                formulations.append([ref, intentions.get(ref, texte(r[2])), str(n), texte(r[colonne]), texte(r[11]), texte(r[12])])
    fusionner('formulations.csv', ['ref', 'intention', 'facon', 'texte', 'ecrit_par', 'verifie_par'], formulations)
    if 'Mots du dialogue' in wb.sheetnames:
        mots = [[texte(r[0]), texte(r[1]), str(n), texte(r[c]), texte(r[6]), texte(r[7])]
                for r in list(wb['Mots du dialogue'].iter_rows(values_only=True))[1:] for n, c in enumerate((3, 4, 5), 1) if texte(r[c])]
        fusionner('mots.csv', ['ref', 'fr', 'facon', 'texte', 'ecrit_par', 'verifie_par'], mots)
    if 'Nombres' in wb.sheetnames:
        importer_nombres(wb)


def importer_nombres(wb):
    nombres = [[texte(r[0]), texte(r[1]), texte(r[3]), texte(r[4]), texte(r[5]), texte(r[6])]
               for r in list(wb['Nombres'].iter_rows(values_only=True))[1:] if texte(r[0])]
    fusionner('nombres-recus.csv', ['ref', 'valeur', 'en_entier', 'a_l_oral', 'ecrit_par', 'verifie_par'], nombres)


# Classeur d'un service (tools/kit_service.py) : écrans, mots du métier, codes et touches vérifiés, demandes
TYPES_CRITIQUES = {'recapitulatif', 'alerte', 'erreur'}


def service_du_classeur(wb, chemin):
    sujet = (wb.properties.subject or '').strip()
    m = re.match(r'service-(.+)-[^-]+\.xlsx$', pathlib.Path(chemin).name)
    return sujet or (m.group(1) if m else None)


def importer_ecrans(wb):
    corpus, variantes, releves = {}, [], []
    for r in list(wb['Écrans'].iter_rows(values_only=True))[1:]:
        ref, releve, traduction = texte(r[0]), texte(r[7]), texte(r[9])
        if releve:
            releves.append([ref, releve, texte(r[16]) if len(r) > 16 else '', texte(r[15]) if len(r) > 15 else ''])
        if not ref or not traduction:
            continue
        if not deux_noms(r[12], r[13]):
            if not texte(r[8]).startswith('Déjà validé'):
                R.attente.append(f'{ref} : deux noms différents attendus')
            continue
        francais = releve or texte(r[6])
        valide_par = f'{texte(r[12])} / relu par {texte(r[13])}'
        complete = preparer(ref, 'écran', francais, traduction)
        if complete:
            corpus[ref] = {'fr': francais, 'cible': complete, 'critique': '1' if texte(r[4]) in TYPES_CRITIQUES else '0',
                           'element': f'{texte(r[1])} : {texte(r[2])}', 'valide_par': valide_par}
        courte = texte(r[10])
        if courte and courte.lower() not in SANS_OBJET:
            version = preparer(ref, 'ussd', francais, courte)
            if version and version != complete:
                variantes.append([ref, 'ussd', version, texte(r[12]), texte(r[13])])
    return corpus, variantes, releves


# Textes vus sur de vrais écrans : un texte de référence, valable aussi pour ses autres écritures vues à l'écran
def importer_textes(wb):
    corpus = {}
    for r in list(wb['Textes relevés'].iter_rows(values_only=True))[1:]:
        ref, francais, traduction = texte(r[0]), texte(r[4]), texte(r[11])
        if not ref or not traduction or texte(r[18]).startswith('Déjà validé'):
            continue
        if not deux_noms(r[15], r[16]):
            R.attente.append(f'{ref} : deux noms différents attendus')
            continue
        complete = preparer(ref, 'texte', francais, traduction)
        if not complete:
            continue
        valide_par = f'{texte(r[15])} / relu par {texte(r[16])}'
        commun = {'cible': complete, 'critique': '1' if texte(r[2]) in ("message d'erreur", 'invite') else '0',
                  'element': f'{texte(r[2])} : {texte(r[1])}', 'valide_par': valide_par}
        corpus[ref] = dict(commun, fr=francais)
        formes = [f.strip() for f in texte(r[5]).split('|') if f.strip() and f.strip() != francais]
        for n, forme in enumerate(formes, 1):
            if preparer(f'{ref}V{n}', 'forme vue', forme, complete):
                corpus[f'{ref}V{n}'] = dict(commun, fr=forme)
    return corpus


def importer_mots_metier(wb):
    entetes, lignes = lire_csv(DOSSIER / 'glossaire.csv')
    refs = {l[0] for l in lignes if l}
    ajoutes = 0
    for r in list(wb['Mots du métier'].iter_rows(values_only=True))[1:]:
        ref, terme, traduction = texte(r[0]), texte(r[1]), texte(r[6])
        if not traduction or not deux_noms(r[7], r[8]):
            continue
        if ref in refs:
            R.attente.append(f'{ref} : déjà au glossaire, gardé tel quel')
            continue
        if sans_accents(terme) in GLOSSAIRE:
            R.attente.append(f'{ref} « {terme} » : terme déjà traduit au glossaire (« {GLOSSAIRE[sans_accents(terme)][0]} ») ; gardé tel quel')
            continue
        lignes.append([ref, terme, texte(r[2]), texte(r[3]), 'Oui' if texte(r[4]) == 'oui' else 'Non', traduction, '', texte(r[7]), texte(r[8]), texte(r[9])])
        R.entrees.append(ref)
        ajoutes += 1
    if ajoutes:
        ecrire_csv(DOSSIER / 'glossaire.csv', entetes, lignes)


def mettre_a_jour_profil(service, wb, releves):
    dossier = racine / 'profiles' / service
    if not dossier.is_dir():
        R.attente.append(f'profiles/{service}/ introuvable : codes et touches non enregistrés')
        return
    if releves:
        ecrire_csv(dossier / 'releves.csv', ['ref', 'texte_exact', 'capture', 'chemin'], releves, bom=False)
        print(f'profiles/{service}/releves.csv : {len(releves)} texte(s) exact(s) relevé(s)')
    entetes, codes = lire_csv(dossier / 'codes.csv')
    for colonne in ('premier_ecran', 'verifie_par'):
        if colonne not in entetes:
            entetes.append(colonne)
            codes = [l + [''] for l in codes]
    i = {e: n for n, e in enumerate(entetes)}
    verifies = {texte(r[0]): r for r in list(wb['Codes'].iter_rows(values_only=True))[1:] if texte(r[6]).lower() == 'oui' and texte(r[8])}
    for l in codes:
        r = verifies.get(l[i['code']])
        if r:
            l[i['fiabilite']], l[i['premier_ecran']], l[i['verifie_par']] = 'vérifié', texte(r[7]), texte(r[8])
    ecrire_csv(dossier / 'codes.csv', entetes, codes, bom=False)
    touches = {texte(r[0]): (texte(r[4]), texte(r[6])) for r in list(wb['Touches'].iter_rows(values_only=True))[1:] if texte(r[4]) and texte(r[6])}
    entetes, raccourcis = lire_csv(dossier / 'raccourcis.csv')
    for l in raccourcis:
        if l[0] in touches:
            l[1], l[2] = touches[l[0]]
    ecrire_csv(dossier / 'raccourcis.csv', entetes, raccourcis, bom=False)
    print(f'profiles/{service} : {len(verifies)} code(s) vérifié(s), {len(touches)} parcours de touches relevé(s)')


def importer_explications(wb, retours=False):
    lignes = []
    for r in list(wb['Termes à expliquer'].iter_rows(values_only=True))[1:]:
        ref = texte(r[0])
        if not ref or not texte(r[6]):
            continue
        notes = []
        explication = nettoyer(ref, 'explication', re.sub(r'\s+', ' ', texte(r[6])))
        courte = nettoyer(ref, 'version courte', re.sub(r'\s+', ' ', texte(r[7])))
        if explication is None or courte is None:
            continue
        explication = gloser(aligner(explication, notes), notes)
        courte = gloser(aligner(courte, notes), notes)
        if notes:
            R.alignes.append(f'{ref} (explication) : {", ".join(notes)}')
        if retours and ref in EXCLUSIONS and deux_noms(r[8], r[9]):
            LEVEES.add(ref)
        lignes.append([ref, texte(r[2]), explication, courte, texte(r[8]), texte(r[9])])
    (fusionner if retours else ranger)('explications-recues.csv', ['ref', 'terme', 'explication', 'courte', 'traduit_par', 'relu_par'], lignes)


# Tableur des termes revus (kit_finale.py --termes-revus) : « Où » dit dans quel fichier et quelle colonne est le texte
OU_REVU = {'Phrase': ('corpus', None), 'Terme': ('glossaire', None), 'Réponse SMS': ('variante', 'sms'),
           'Réponse USSD': ('variante', 'ussd'), 'Réponse voix': ('variante', 'voix'),
           'Explication': ('explication', 'explication'), 'Explication courte': ('explication', 'courte')}


def importer_termes_revus(wb):
    """Après un changement de terme décidé par l'équipe, la nouvelle traduction signée de deux noms remplace l'ancienne
    là où elle se trouve, même hors finale : c'est l'équipe qui a demandé de la refaire"""
    nouvelles = {}
    for r in list(wb['Termes revus'].iter_rows(values_only=True))[1:]:
        ref, ou, francais, brute = texte(r[0]), texte(r[1]), texte(r[3]), texte(r[6])
        if not ref or not brute or ou not in OU_REVU or not deux_noms(r[7], r[8]):
            continue
        if OU_REVU[ou][0] == 'explication':
            notes = []
            traduction = nettoyer(ref, ou, re.sub(r'\s+', ' ', brute))
            traduction = traduction and gloser(aligner(traduction, notes), notes)
        else:
            traduction = preparer(ref, ou, francais, brute)
        if traduction:
            nouvelles.setdefault(OU_REVU[ou][0], {})[(ref, OU_REVU[ou][1])] = (traduction, texte(r[7]), texte(r[8]))
            if ref in EXCLUSIONS:
                LEVEES.add(ref)
    for quoi, textes in nouvelles.items():
        remplacer_revus(quoi, textes)


def remplacer_revus(quoi, textes):
    chemin, cle, colonne, signes = {
        'corpus': (DOSSIER / 'corpus.csv', 'id', lambda c: 'cible', ('valide_par',)),
        'glossaire': (DOSSIER / 'glossaire.csv', 0, lambda c: 5, (7, 8)),
        'variante': (FINALE / 'variantes.csv', 'ref', lambda c: 'cible', ('traduit_par', 'relu_par')),
        'explication': (FINALE / 'explications-recues.csv', 'ref', lambda c: c, ('traduit_par', 'relu_par'))}[quoi]
    entetes, lignes = lire_csv(chemin)
    i = {e: n for n, e in enumerate(entetes)}
    position = lambda c: c if isinstance(c, int) else i[c]
    for l in lignes:
        canal = l[i['canal']] if quoi == 'variante' else None
        for (ref, ou), (traduction, ecrit, verifie) in textes.items():
            if l[position(cle)] != ref or (quoi == 'variante' and canal != ou):
                continue
            l[position(colonne(ou))] = traduction
            if len(signes) == 1:
                l[position(signes[0])] = f'{ecrit} / relu par {verifie}'
            else:
                l[position(signes[0])], l[position(signes[1])] = ecrit, verifie
            R.entrees.append(f'{ref} ({quoi}{", " + ou if ou else ""})')
    ecrire_csv(chemin, entetes, lignes, bom=chemin.name in ('corpus.csv', 'glossaire.csv'))


def phrases_de_test():
    """Les phrases des tests à l'aveugle, écrites sans accents ni ponctuation : elles n'entrent jamais dans les formulations"""
    simple = lambda t: re.sub(r'[^a-z0-9]+', ' ', sans_accents(t.lower())).strip()
    return {simple(l[2]) for nom in ('test-recu.csv', 'test-recu-2.csv') for l in lire_csv(FINALE / nom)[1] if len(l) > 2}, simple


def importer_scenarios(wb):
    """Les dix scénarios du jury (kit_finale.py --jury) : quinze façons par situation, intention donnée par la ligne"""
    tests, simple = phrases_de_test()
    lignes = []
    for r in list(wb['Scénarios'].iter_rows(values_only=True))[1:]:
        ref, intention = texte(r[0]), texte(r[3])
        for n in range(1, 16):
            phrase = texte(r[7 + n]) if len(r) > 7 + n else ''
            if not ref or not phrase:
                continue
            if simple(phrase) in tests:
                R.refus.append(f'{ref} (façon {n}) : phrase d\'un test à l\'aveugle, jamais apprise | {phrase}')
                continue
            lignes.append([ref, intention, str(n), phrase, texte(r[23]), texte(r[24])])
    if lignes:
        fusionner('formulations.csv', ['ref', 'intention', 'facon', 'texte', 'ecrit_par', 'verifie_par'], lignes)


def importer_collecte(wb):
    """Tableur de collecte (kit_finale.py --collecte) : un onglet par scénario, reconnu à sa case A1. La réponse du
    haut entre au corpus si elle est signée de deux noms ; chaque façon signée entre aux formulations avec l'intention
    de sa ligne, une demande hors sujet à part (finale/hors-sujet.csv), jamais une phrase d'un test à l'aveugle."""
    modeles = sources('reponses.csv')
    tests, simple = phrases_de_test()
    entetes, lignes = lire_csv(DOSSIER / 'corpus.csv')
    i = {e: n for n, e in enumerate(entetes)}
    # Une réponse déjà validée revient pré-remplie : seule une correction est une nouvelle traduction
    valides = {l[i[cle]].strip(): l[i['cible']].strip() for l in lignes for cle in ('id', 'fr')}
    # Tableur de reprise (--collecte-revue) : le sens choisi dans la liste, en français simple, donne l'intention
    chemin_choix = DOSSIER / 'finale' / 'collecte-choix.csv'
    choix = {l['libelle']: l['intention'] for l in csv.DictReader(open(chemin_choix, encoding='utf-8'))} if chemin_choix.exists() else {}
    corpus, formulations, hors_sujet = {}, [], []
    for ws in wb.worksheets:
        if texte(ws['A1'].value) != 'ID Scénario':
            continue
        scenario, ref = texte(ws['B1'].value), texte(ws['H1'].value)
        reponse = texte(ws['B4'].value)
        francais = francais_de(modeles[ref]['fr']) if ref in modeles else ''
        deja = valides.get(ref) or valides.get(francais.strip())
        if francais and reponse and reponse != deja and deux_noms(ws['B5'].value, ws['D5'].value):
            cible = preparer(ref, 'complète', francais, reponse)
            if cible:
                corpus[ref] = {'fr': francais, 'cible': cible, 'critique': modeles[ref]['critique'], 'element': modeles[ref]['intention'],
                               'priorite': modeles[ref]['priorite'], 'valide_par': f'{texte(ws["B5"].value)} / relu par {texte(ws["D5"].value)}'}
        for r in ws.iter_rows(min_row=8, values_only=True):
            numero, phrase, intention = texte(r[0]), texte(r[3]), texte(r[7])
            intention = choix.get(intention, intention)
            if not numero or not phrase or not intention:
                continue
            if simple(phrase) in tests:
                R.refus.append(f'{scenario} {numero} : phrase d\'un test à l\'aveugle, jamais apprise | {phrase}')
                continue
            ligne = [f'{scenario}-{int(float(numero)):03d}', intention, '1', phrase, texte(r[4]), texte(r[5])]
            (hors_sujet if intention == 'inconnue' else formulations).append(ligne)
    entetes = ['ref', 'intention', 'facon', 'texte', 'ecrit_par', 'verifie_par']
    if formulations:
        fusionner('formulations.csv', entetes, formulations)
    if hors_sujet:
        fusionner('hors-sujet.csv', entetes, hors_sujet)
    return corpus


def importer_vocabulaire(wb):
    """Vocabulaire des scénarios : jusqu'à trois façons par mot ; son intention (finale/vocabulaire.csv) le rend parlant"""
    lignes = [[texte(r[0]), texte(r[3]), str(n), texte(r[5 + n]), texte(r[9]), texte(r[10])]
              for r in list(wb['Vocabulaire'].iter_rows(values_only=True))[1:] if texte(r[0]) for n in (1, 2, 3) if texte(r[5 + n])]
    if lignes:
        fusionner('mots.csv', ['ref', 'fr', 'facon', 'texte', 'ecrit_par', 'verifie_par'], lignes)


def importer_gsm7(wb):
    """Écriture sur l'USSD des lettres que le téléphone n'affiche pas : deux noms, seulement des lettres de son
    alphabet. Un texte validé qui se confondrait avec un autre garde ses accents (finale/gsm7-gardes.csv) ; s'il
    restait une confusion malgré cela, rien n'est enregistré."""
    import gsm7
    proposees = {}
    for r in list(wb['Écriture USSD'].iter_rows(values_only=True))[1:]:
        lettre, ecriture = texte(r[0]), texte(r[4])
        if not lettre or not ecriture:
            continue
        if not deux_noms(r[5], r[6]):
            R.attente.append(f'{lettre} : deux noms différents attendus (« Décidé par », « Vérifié par »)')
            continue
        hors = gsm7.hors_alphabet(ecriture)
        if hors:
            R.refus.append(f"{lettre} : « {ecriture} » a des lettres que le téléphone n'affiche pas ({' '.join(sorted(hors))})")
            continue
        proposees[lettre] = [lettre, ecriture, texte(r[5]), texte(r[6])]
    if not proposees:
        return
    table = {l[0]: l for l in lire_csv(FINALE / 'gsm7.csv')[1]} | proposees
    gardes, paires = gsm7.gardes_necessaires(gsm7.textes_affichables(DOSSIER), {l: v[1] for l, v in table.items()})
    if paires:
        R.refus.append(f'écriture USSD : {len(paires)} paire(s) de phrases validées deviendraient identiques ; rien n\'est enregistré')
        R.refus.extend(f'   « {a} » et « {b} »' for a, b in paires[:10])
        return
    ecrire_csv(FINALE / 'gsm7.csv', ['lettre', 'ecriture', 'decide_par', 'verifie_par'], sorted(table.values()), bom=False)
    ecrire_csv(FINALE / 'gsm7-gardes.csv', ['texte'], [[t] for t in sorted(gardes)], bom=False)
    print(f'gsm7.csv : {len(proposees)} écriture(s) sur l\'USSD enregistrée(s)')
    for t in sorted(gardes):
        R.alignes.append(f'« {t} » garde ses accents sur l\'USSD : sans eux, il se confondrait avec un autre texte validé')


# Formats du dictaphone et du studio de voix (selon le navigateur) ; taille d'un morceau de quelques secondes
FORMATS_AUDIO = {'.m4a', '.mp3', '.wav', '.webm', '.ogg'}
TAILLE_AUDIO = (2_000, 2_000_000)
ENTETES_VOIX = ['fichier', 'ref', 'texte', 'audio', 'empreinte', 'enregistre_par', 'ecoute_par', 'ecoute_par_2']


def morceaux_valides():
    """Les morceaux que Mayem dit aujourd'hui au téléphone (tools/voix-a-enregistrer.js) : fichier -> (réf., texte)"""
    import subprocess
    sortie = subprocess.run(['node', '--experimental-strip-types', '--disable-warning=ExperimentalWarning', str(racine / 'tools' / 'voix-a-enregistrer.js'),
                             '--langue', DOSSIER.name], cwd=racine, capture_output=True, text=True, encoding='utf-8', check=True)
    donnees = json.loads(sortie.stdout)
    return {**{m['fichier']: (p['ref'], m['texte']) for p in donnees['phrases'] for m in p['morceaux']},
            **{v['fichier']: (v['fichier'], v['texte']) for v in donnees['valeurs']}}


def simple(nom):
    """Un prénom tel que le studio de voix l'écrit dans ses noms de fichier (« Écoute B » -> « ecoute-b »)"""
    return re.sub(r'[^a-z0-9]+', '-', sans_accents(texte(nom))).strip('-') or 'locuteur'


def enregistrements(dossier, extrait):
    """Fichiers audio du dossier, et ceux des .zip du studio (« RF001-1~prenom.webm », sortis dans extrait) :
    morceau -> [(fichier, voix)]"""
    import zipfile
    fichiers = [f for f in dossier.iterdir() if f.is_file()]
    for archive in [f for f in fichiers if f.suffix.lower() == '.zip']:
        with zipfile.ZipFile(archive) as z:
            for nom in z.namelist():
                if pathlib.Path(nom).suffix.lower() in FORMATS_AUDIO and '/' not in nom.strip('/'):
                    z.extract(nom, extrait)
                    fichiers.append(extrait / nom)
    trouves = {}
    for f in fichiers:
        if f.suffix.lower() != '.zip' and f.name != 'liste.csv':
            morceau, _, voix = f.stem.partition('~')
            trouves.setdefault(morceau.lower(), []).append((f, voix))
    return trouves


def trois_noms(voix, ecoute, ecoute_2):
    noms = [texte(n).lower() for n in (voix, ecoute, ecoute_2)]
    return all(noms) and len(set(noms)) == 3


def importer_voix(wb, chemin):
    """Voix de Mayem au téléphone : un morceau entre s'il porte trois noms différents (la voix et deux écoutes), si son
    texte est encore celui que Mayem dit, et si son fichier est là, dans un format lu par le téléphone et le navigateur.
    Le fichier est copié dans packs/<langue>/voix/ ; un nouvel enregistrement signé remplace l'ancien du même morceau."""
    import tempfile
    dossier = AUDIO or pathlib.Path(chemin).resolve().parent / 'voix'
    if not dossier.is_dir():
        R.refus.append(f'voix : dossier des enregistrements introuvable ({dossier}) ; le donner avec --audio DOSSIER')
        return
    with tempfile.TemporaryDirectory(prefix='voix-') as extrait:
        ranger_voix(wb, dossier, enregistrements(dossier, pathlib.Path(extrait)))


def ranger_voix(wb, dossier, recus):
    valides = morceaux_valides()
    lignes = list(wb['Voix à enregistrer'].iter_rows(values_only=True))
    col = {nom: i for i, nom in enumerate(texte(c) for c in lignes[0])}
    nouvelles = {}
    for r in lignes[1:]:
        fichier = texte(r[col['Nom du fichier']])
        noms = [texte(r[col[c]]) for c in ('Enregistré par', 'Écouté par', 'Écouté aussi par')]
        if fichier and any(noms):
            audio = morceau_signe(fichier, noms, texte(r[col['À DIRE (ce morceau)']]), valides, recus.get(fichier.lower(), []))
            if audio:
                nouvelles[fichier] = (audio, *valides[fichier], noms)
    if nouvelles:
        enregistrer_voix(nouvelles)
    else:
        print('voix : aucun enregistrement signé à importer')


def morceau_signe(fichier, noms, dit, valides, candidats):
    """Le fichier audio d'un morceau signé de trois noms, encore dit au téléphone ; sinon None, la raison au rapport"""
    if not trois_noms(*noms):
        return R.attente.append(f'{fichier} : trois noms différents attendus (« Enregistré par », « Écouté par », « Écouté aussi par »)')
    if fichier not in valides:
        return R.refus.append(f"{fichier} : ce morceau n'est plus dit au téléphone")
    if dit != valides[fichier][1]:
        return R.refus.append(f'{fichier} : le texte validé a changé depuis le tableur ; à réenregistrer avec « {valides[fichier][1]} »')
    if not candidats:
        return R.attente.append(f'{fichier} : fichier audio absent du dossier des enregistrements')
    # Plusieurs voix pour un morceau : celle que nomme « Enregistré par »
    choisis = candidats if len(candidats) == 1 else [c for c in candidats if c[1] == simple(noms[0])]
    if len(choisis) != 1:
        return R.attente.append(f"{fichier} : « Enregistré par » doit nommer une des voix reçues ({', '.join(c[1] for c in candidats)})")
    audio = choisis[0][0]
    if audio.suffix.lower() not in FORMATS_AUDIO:
        return R.refus.append(f'{fichier} : format {audio.suffix} ; enregistrer avec le studio de voix ou le dictaphone du téléphone (.m4a)')
    if not TAILLE_AUDIO[0] <= audio.stat().st_size <= TAILLE_AUDIO[1]:
        return R.refus.append(f'{fichier} : fichier de {audio.stat().st_size} octets ; un morceau de quelques secondes est attendu')
    return audio


def enregistrer_voix(nouvelles):
    """Copie les fichiers dans packs/<langue>/voix/, en mp3 quand ffmpeg est là (tools/voix_mp3.py), et les note dans
    finale/voix-recues.csv, avec leur empreinte"""
    import hashlib, shutil
    import voix_mp3
    convertir = voix_mp3.outil()
    voix = DOSSIER / 'voix'
    voix.mkdir(exist_ok=True)
    table = {l[0]: l for l in lire_csv(FINALE / 'voix-recues.csv')[1]}
    for fichier, (audio, ref, attendu, noms) in sorted(nouvelles.items()):
        for ancien in voix.glob(f'{fichier}.*'):
            ancien.unlink()
        cible = voix / f'{fichier}{audio.suffix.lower()}'
        shutil.copyfile(audio, cible)
        if convertir and cible.suffix != '.mp3':
            voix_mp3.en_mp3(cible, cible.with_suffix('.mp3'))
            cible.unlink()
            cible = cible.with_suffix('.mp3')
        table[fichier] = [fichier, ref, attendu, cible.name, hashlib.sha256(cible.read_bytes()).hexdigest(), *noms]
    ecrire_csv(FINALE / 'voix-recues.csv', ENTETES_VOIX, [table[f] for f in sorted(table)], bom=False)
    print(f'voix-recues.csv : {len(nouvelles)} morceau(x) enregistré(s) et signé(s), copiés dans {voix.relative_to(racine)}')
    if not convertir:
        R.alignes.append('ffmpeg introuvable : voix gardées dans leur format ; les convertir en mp3 avec python3 tools/voix_mp3.py')

def importer_test(wb, onglet='Test', fichier='test-recu.csv'):
    lignes = [[texte(r[0]), str(n), texte(r[c])] for r in list(wb[onglet].iter_rows(values_only=True))[1:] for n, c in ((1, 2), (2, 3)) if texte(r[c])]
    ecrire_csv(FINALE / fichier, ['ref', 'facon', 'texte'], lignes, bom=False)
    print(f'{fichier} : {len(lignes)} phrase(s) de test à l\'aveugle')


# Page du téléphone (tools/kit_service.py --page) : le travail renvoyé (fichier .html, ou texte « MAYEM-TRAVAIL ») est
# reporté dans le classeur du service, puis importé comme lui, avec les mêmes contrôles
def travail_de_page(chemin):
    contenu = pathlib.Path(chemin).read_text(encoding='utf-8')
    m = re.search(r'<script id="travail" type="application/json">(.*?)</script>', contenu, re.S)
    brut = m.group(1) if m else re.sub(r'^.*?MAYEM-TRAVAIL\s*', '', contenu, flags=re.S)
    return json.loads(brut.replace('<\\/', '</'))


def fusionner_travaux(travaux):
    items = {}
    for t in travaux:
        for cle, x in t.get('items', {}).items():
            if cle not in items or x.get('m', 0) > items[cle].get('m', 0):
                items[cle] = x
    return items


COLONNES_PAGE = {  # section -> onglet, colonne de la traduction, du traducteur, du relecteur, du commentaire (1 = A)
    'textes': ('Textes relevés', 12, 16, 17, 19), 'mots': ('Mots du métier', 7, 8, 9, 10),
    'demandes': ('Demandes', 7, 12, 13, 14), 'ecrans': ('Écrans', 10, 13, 14, 15)}


def classeur_de_page(fichiers):
    import subprocess, tempfile
    travaux = [travail_de_page(f) for f in fichiers]
    service = travaux[0].get('service')
    dossier = pathlib.Path(tempfile.mkdtemp())
    subprocess.run([sys.executable, str(racine / 'tools' / 'kit_service.py'), service, '--langue', DOSSIER.name, '--dossier', str(dossier)],
                   check=True, stdout=subprocess.DEVNULL)
    chemin = next(dossier.glob('service-*.xlsx'))
    wb = load_workbook(chemin)
    items = fusionner_travaux(travaux)
    for section, (onglet, c_trad, c_tp, c_rp, c_note) in COLONNES_PAGE.items():
        ws = wb[onglet]
        lignes = {ws.cell(n, 1).value: n for n in range(2, ws.max_row + 1)}
        traduites = relues = 0
        for cle, x in items.items():
            sec, ref = cle.split(':', 1)
            if sec != section or ref not in lignes:
                continue
            n = lignes[ref]
            if section == 'demandes':
                for i, facon in enumerate((x.get('f') or [])[:5]):
                    ws.cell(n, c_trad + i, (facon or '').strip() or None)
            else:
                ws.cell(n, c_trad, (x.get('t') or '').strip() or None)
                if section == 'ecrans' and (x.get('c') or '').strip():
                    ws.cell(n, 11, x['c'].strip())
            ws.cell(n, c_tp, x.get('tp') or None)
            relu = x.get('s') in ('confirme', 'corrige') and x.get('rp')
            ws.cell(n, c_rp, x['rp'] if relu else None)
            notes = [x.get('n'), x.get('nr'), 'corrigé à la relecture' if x.get('s') == 'corrige' else None]
            ancien = texte(ws.cell(n, c_note).value)
            if not ancien.startswith('Déjà validé') and any(notes):
                ws.cell(n, c_note, ' ; '.join(t for t in notes if t))
            traduites += 1
            relues += bool(relu)
        print(f'page du téléphone, {onglet} : {traduites} ligne(s) reçue(s), {relues} relue(s) par une autre personne')
    return wb, chemin


def importer_ecrans_appli(wb):
    """Tableur des écrans d'une application (kit_finale.py --ecrans-appli) : chaque texte signé de deux noms, mêmes cases
    {…} et mêmes chiffres que le français, sans dépasser la place de l'écran, va dans finale/ecrans.csv. Mayem le
    retrouve à son français, quelle que soit l'application. Une ligne réimportée remplace la précédente (même clé)."""
    entetes = ['cle', 'fr', 'cible', 'ecrit_par', 'verifie_par']
    nouvelles = {}
    for r in list(wb['Écrans appli'].iter_rows(values_only=True))[1:]:
        cle, francais, place, brute = texte(r[0]), texte(r[2]), r[4], texte(r[7])
        if not cle or not brute or brute.lower() in SANS_OBJET:
            continue
        if not deux_noms(r[8], r[9]):
            R.attente.append(f'{cle} : deux noms différents attendus (« Écrit par », « Vérifié par »)')
            continue
        traduction = preparer(cle, 'écran', francais, brute)
        if not traduction:
            continue
        if isinstance(place, (int, float)) and place > 0 and len(traduction) > place:
            R.refus.append(f'{cle} (écran) : {len(traduction)} signes pour {int(place)} de place | {brute}')
            continue
        nouvelles[cle] = [cle, francais, traduction, texte(r[8]), texte(r[9])]
        R.entrees.append(cle)
    _, lignes = lire_csv(FINALE / 'ecrans.csv') if (FINALE / 'ecrans.csv').exists() else (entetes, [])
    gardees = [l for l in lignes if l[0] not in nouvelles] + list(nouvelles.values())
    ecrire_csv(FINALE / 'ecrans.csv', entetes, gardees, bom=False)
    print(f"ecrans.csv : {len(nouvelles)} texte(s) d'écran importé(s), {len(gardees)} en tout")


def main():
    global EXCLUSIONS_ACTIVES
    fichiers = [a for a in ARGS if not a.startswith('--')]
    if not fichiers:
        sys.exit(__doc__)
    corpus, variantes = {}, []
    pages = [f for f in fichiers if not f.endswith('.xlsx')]
    if pages:
        fichiers = [f for f in fichiers if f.endswith('.xlsx')] + [classeur_de_page(pages)]
    for chemin in fichiers:
        if isinstance(chemin, tuple):
            wb, chemin = chemin
        else:
            wb = load_workbook(chemin, data_only=True)
        onglets = set(wb.sheetnames)
        # Un tableur de retours peut réunir réponses, nombres et explications : chacun n'y remplace que ses lignes
        retours = 'Retours' in onglets
        EXCLUSIONS_ACTIVES = not (retours or 'Termes revus' in onglets)
        if 'Écrans' in onglets:
            service = service_du_classeur(wb, chemin)
            c, v, releves = importer_ecrans(wb)
            corpus.update(c); variantes += v
            if 'Textes relevés' in onglets:
                corpus.update(importer_textes(wb))
            importer_mots_metier(wb)
            importer_demandes(wb)
            if service:
                mettre_a_jour_profil(service, wb, releves)
            continue
        if 'Réponses' in onglets:
            c, v = importer_reponses(wb)
            corpus.update(c); variantes += v
            corpus.update(importer_menus(wb))
            variantes += importer_courtes(wb)
        if 'Demandes' in onglets:
            importer_demandes(wb)
        elif retours and 'Nombres' in onglets:
            importer_nombres(wb)
        if 'Termes à expliquer' in onglets:
            importer_explications(wb, retours)
        if 'Test' in onglets:
            importer_test(wb)
        if 'Test 2' in onglets:
            importer_test(wb, 'Test 2', 'test-recu-2.csv')
        if 'Écriture USSD' in onglets:
            importer_gsm7(wb)
        if 'Scénarios' in onglets:
            importer_scenarios(wb)
        if 'Vocabulaire' in onglets:
            importer_vocabulaire(wb)
        if 'Termes revus' in onglets:
            importer_termes_revus(wb)
        if 'Instructions_Locuteurs' in onglets:
            corpus.update(importer_collecte(wb))
        if 'Écrans appli' in onglets:
            importer_ecrans_appli(wb)
        if 'Voix à enregistrer' in onglets:
            importer_voix(wb, chemin)
        if not onglets & {'Réponses', 'Demandes', 'Nombres', 'Termes à expliquer', 'Test', 'Test 2', 'Écriture USSD', 'Scénarios',
                          'Vocabulaire', 'Termes revus', 'Instructions_Locuteurs', 'Écrans appli', 'Voix à enregistrer'}:
            print(f'{chemin} : tableur non reconnu, ignoré')
    if corpus:
        ajouter_corpus(corpus)
    if variantes:
        ajouter_variantes(variantes)
        print(f'variantes.csv : {len(variantes)} version(s) USSD, SMS ou voix')
    if LEVEES:
        entetes, lignes = lire_csv(FINALE / 'exclusions.csv')
        ecrire_csv(FINALE / 'exclusions.csv', entetes, [l for l in lignes if l[0] not in LEVEES], bom=False)
        print(f'exclusions.csv : mise de côté levée pour {", ".join(sorted(LEVEES))} (nouvelle traduction signée)')
    R.afficher()


if __name__ == '__main__':
    main()
