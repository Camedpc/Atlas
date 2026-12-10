"""Vérification formelle par Lean 4 (avec Mathlib) des preuves rédigées par le vérificateur.

Le juge du vérificateur rédige, quand il le peut, un fichier Lean 4 qui formalise la démonstration : les prémisses en
hypothèses du théorème, l'énoncé du nœud en conclusion. Atlas le compile ici dans le projet Lake de l'image Docker
(ATLAS_LEAN_PROJET, Mathlib précompilé) : la preuve n'est retenue que si elle compile sans erreur, sans `sorry` et
sans les échappatoires qui feraient passer n'importe quoi (axiome ajouté, `native_decide`, code non sûr).

Sans Lean installé (dev local, tests), `disponible()` est faux et le vérificateur juge comme avant.
"""

import asyncio
import os
import re
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path

from . import config

# Mots qui permettent de « prouver » sans prouver : refusés avant même de compiler.
INTERDITS = {
    "sorry": "`sorry` (preuve laissée en blanc)",
    "admit": "`admit` (preuve laissée en blanc)",
    "axiom": "`axiom` (hypothèse ajoutée hors des prémisses : mets-la en hypothèse du théorème)",
    "native_decide": "`native_decide` (fait confiance au compilateur)",
    "implemented_by": "`implemented_by`",
    "extern": "`extern`",
    "unsafe": "`unsafe`",
    "opaque": "`opaque`",
    "#exit": "`#exit` (arrête la vérification du fichier)",
    "elab": "métaprogrammation (`elab`)",
    "macro": "métaprogrammation (`macro`)",
    "syntax": "métaprogrammation (`syntax`)",
}
LONGUEUR_MAX_SORTIE = 4000

_limite: asyncio.Semaphore | None = None


@dataclass
class ResultatLean:
    ok: bool
    sortie: str
    """Erreurs du compilateur, ou raison du refus ; vide si la preuve compile."""


# ── Fonctions pures ──────────────────────────────────────────────────────────


def sans_commentaires(code: str) -> str:
    """Le code sans ses commentaires (`--` et `/- … -/`, imbriqués), pour ne pas refuser un mot écrit en commentaire."""
    resultat, profondeur, i = [], 0, 0
    while i < len(code):
        if code.startswith("/-", i):
            profondeur, i = profondeur + 1, i + 2
        elif profondeur and code.startswith("-/", i):
            profondeur, i = profondeur - 1, i + 2
        elif profondeur:
            i += 1
        elif code.startswith("--", i):
            fin = code.find("\n", i)
            i = len(code) if fin < 0 else fin
        else:
            resultat.append(code[i])
            i += 1
    return "".join(resultat)


def refus(code: str) -> str | None:
    """Raison pour laquelle le fichier ne peut pas compter comme preuve, sans le compiler ; None s'il est recevable."""
    if not code.strip():
        return "Aucun code Lean."
    texte = sans_commentaires(code)
    for mot, raison in INTERDITS.items():
        if re.search(rf"(?<![\w.]){re.escape(mot)}(?![\w])", texte):
            return f"Interdit dans une preuve vérifiée : {raison}."
    for ligne in texte.splitlines():
        if ligne.startswith("import ") and not all(m.split(".")[0] == "Mathlib" for m in ligne.split()[1:]):
            return f"Seul Mathlib peut être importé : « {ligne.strip()} »."
    if not re.search(r"(?<![\w.])(theorem|lemma)\s", texte):
        return "Le fichier doit énoncer un `theorem` (ou `lemma`) : l'énoncé du nœud, ses prémisses en hypothèses."
    return None


def lire_sortie(code_retour: int, sortie: str) -> ResultatLean:
    """Verdict de Lean d'après son code de retour et sa sortie : un `sorry` laissé par une tactique ne fait qu'un
    avertissement, il faut le chercher dans la sortie."""
    sortie = sortie.strip()
    if code_retour != 0 or re.search(r"(^|\s)error:", sortie):
        return ResultatLean(False, sortie[-LONGUEUR_MAX_SORTIE:] or f"Lean a échoué (code {code_retour}).")
    if "declaration uses 'sorry'" in sortie:
        return ResultatLean(False, "La preuve contient un `sorry`.")
    return ResultatLean(True, "")


# ── Compilation ──────────────────────────────────────────────────────────────


def projet() -> Path:
    return Path(os.environ.get("ATLAS_LEAN_PROJET") or "/opt/lean_atlas")


def disponible() -> bool:
    """Lean est installé, avec le projet Lake où Mathlib est précompilé."""
    lakefile = (projet() / "lakefile.toml").exists() or (projet() / "lakefile.lean").exists()
    return lakefile and shutil.which("lake") is not None


async def compiler(code: str) -> ResultatLean:
    """Compile le fichier dans le projet Lake (au plus ATLAS_MAX_LEAN à la fois : `import Mathlib` prend
    plusieurs Go de mémoire)."""
    global _limite
    if (raison := refus(code)) is not None:
        return ResultatLean(False, raison)
    if _limite is None:
        _limite = asyncio.Semaphore(config.MAX_LEAN)
    dossier = config.ESPACE_TRAVAIL / ".verificateur" / "lean"
    dossier.mkdir(parents=True, exist_ok=True)
    fichier = dossier / f"Preuve_{uuid.uuid4().hex}.lean"
    fichier.write_text(code, encoding="utf-8")
    try:
        async with _limite:
            processus = await asyncio.create_subprocess_exec(
                "lake", "env", "lean", str(fichier),
                cwd=projet(),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            try:
                sortie, _ = await asyncio.wait_for(processus.communicate(), config.DELAI_LEAN)
            except TimeoutError:
                processus.kill()
                await processus.wait()
                return ResultatLean(False, f"Lean n'a pas fini en {config.DELAI_LEAN} s.")
        texte = sortie.decode("utf-8", "replace").replace(str(fichier), "Preuve.lean")
        return lire_sortie(processus.returncode or 0, texte)
    finally:
        fichier.unlink(missing_ok=True)
