"""Vérificateur : juge chaque démonstration « à vérifier » seule, avec l'énoncé de son nœud et ceux de ses prémisses.

Chaque jugement est un thread Codex éphémère, sans outils ni recherche web, qui répond en sortie structurée. Le
modèle économique juge d'abord ; un verdict « invalide » ou peu sûr est rejugé par le modèle de recours, dont le
verdict fait foi. C'est Python qui écrit le verdict (validite, confiance) et sa justification dans le journal.

Lean 4 : avec son verdict, le juge rédige si possible une preuve Lean 4 (Mathlib) de la liaison. Atlas la compile
(`lean.py`) ; si Lean la refuse, le même thread reçoit les erreurs et corrige (ATLAS_ESSAIS_LEAN fois au plus). Une
preuve qui compile rend la démonstration valide avec une confiance de 1, et elle est gardée avec le verdict : la vue
dessine alors la liaison en vert.
"""

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, replace
from typing import Any, Literal

from openai_codex import ApprovalMode, AsyncCodex, AsyncThread, Sandbox
from openai_codex.types import ReasoningEffort

from .. import decisions, ecriture, lecture, navigation
from ..modeles import Demonstration, LigneNoeud
from . import agent, config, lean
from .consignes import consigne

AUTEUR = "verificateur"

SCHEMA_VERDICT: dict[str, Any] = {
    "type": "object",
    "properties": {
        "validite": {"type": "string", "enum": ["valide", "invalide"]},
        "confiance": {"type": "number"},
        "justification": {"type": "string"},
        "lean": {"type": "string"},
    },
    "required": ["validite", "confiance", "justification", "lean"],
    "additionalProperties": False,
}


@dataclass
class Verdict:
    validite: Literal["valide", "invalide"]
    confiance: float
    justification: str
    modele: str
    lean: str = ""
    """Preuve Lean 4 proposée par le juge (vide s'il n'a pas pu formaliser) ; elle ne compte qu'une fois compilée."""
    lean_verifie: bool = False
    """Vrai si Lean a compilé `lean` sans `sorry`."""


# ── Fonctions pures ──────────────────────────────────────────────────────────


def demande(demonstration: Demonstration, noeuds: dict[str, LigneNoeud]) -> str:
    """Tout ce que voit le vérificateur : le nœud, ses prémisses et la démonstration."""
    noeud = noeuds[demonstration.noeud_id]
    def premisse(p: str) -> str:
        if p not in noeuds:
            return f"### {p}\n(nœud introuvable)"
        n = noeuds[p]
        if n.type == "decision":  # un choix posé avec ses raisons : à tenir pour acquis, comme une hypothèse
            return f"### {p} — décision : {n.nom}\n{n.enonce}\n{decisions.texte(n.details)}"
        return f"### {p} — {n.nom}\n{n.enonce}"

    premisses = "\n\n".join(premisse(p) for p in demonstration.justifie_par)
    return (
        f"# Nœud à établir : {noeud.id} — {noeud.nom}\n{noeud.enonce}\n\n"
        f"# Prémisses\n{premisses or '(aucune)'}\n\n"
        f"# Démonstration « {demonstration.nom_demonstration} »\n{demonstration.demonstration}"
    )


def lire_verdict(texte: str | None, modele: str) -> Verdict:
    donnees = json.loads(texte or "")
    if donnees.get("validite") not in ("valide", "invalide"):
        raise ValueError(f"Verdict illisible : {texte}")
    confiance = min(1.0, max(0.0, float(donnees["confiance"])))
    justification = str(donnees.get("justification", "")).strip()
    return Verdict(donnees["validite"], confiance, justification, modele, lean=str(donnees.get("lean") or "").strip())


def apres_lean(verdict: Verdict, resultat: lean.ResultatLean) -> Verdict:
    """Le verdict une fois la preuve Lean compilée : valide, sûr, et marqué vérifié par Lean."""
    if not resultat.ok:
        return replace(verdict, lean_verifie=False)
    justification = f"{verdict.justification} Preuve vérifiée par Lean 4 (Mathlib).".strip()
    return replace(verdict, validite="valide", confiance=1.0, justification=justification, lean_verifie=True)


def demande_correction(resultat: lean.ResultatLean, essai: int) -> str:
    return (
        f"Lean 4 refuse ta preuve (essai {essai}/{config.ESSAIS_LEAN}) :\n\n```\n{resultat.sortie}\n```\n\n"
        "Corrige le fichier Lean (en entier) et redonne ton verdict au même format. Si la liaison ne se formalise "
        "pas, laisse `lean` vide."
    )


def a_rejuger(verdict: Verdict, seuil: float) -> bool:
    return verdict.validite == "invalide" or verdict.confiance < seuil


def a_verifier(demonstrations: list[Demonstration], noeud_ids: list[str]) -> list[Demonstration]:
    """Démonstrations « à vérifier » des nœuds demandés (tous si la liste est vide)."""
    return [
        d for d in demonstrations if d.validite == "a_verifier" and (not noeud_ids or d.noeud_id in noeud_ids)
    ]


# ── Jugement ─────────────────────────────────────────────────────────────────


async def juger(codex: AsyncCodex, texte: str, modele: str, effort: str) -> tuple[Verdict, AsyncThread]:
    """Verdict du juge, et son thread (pour lui renvoyer les erreurs de Lean)."""
    dossier = config.ESPACE_TRAVAIL / ".verificateur"
    dossier.mkdir(parents=True, exist_ok=True)
    thread = await codex.thread_start(
        model=modele,
        # Il n'a besoin d'aucune commande. Sur la VM, où le sandbox Linux ne peut pas démarrer, elles échouent toutes.
        sandbox=Sandbox.read_only,
        approval_mode=ApprovalMode.deny_all,
        cwd=str(dossier),
        developer_instructions=consigne("verificateur"),
        ephemeral=True,
        config={"web_search": "disabled", "project_root_markers": [], "features": {"hooks": False}},
    )
    return await tour(thread, texte, modele, effort), thread


async def tour(thread: AsyncThread, texte: str, modele: str, effort: str) -> Verdict:
    resultat = await thread.run(texte, effort=ReasoningEffort(effort), output_schema=SCHEMA_VERDICT)
    if resultat.status.value != "completed":
        message = resultat.error.message if resultat.error is not None else resultat.status.value
        raise RuntimeError(f"Jugement non terminé : {message}")
    return lire_verdict(resultat.final_response, modele)


def modeles_juges() -> tuple[str, str]:
    """Modèles du juge économique et du recours (ATLAS_MODELE_VERIFICATEUR, ATLAS_MODELE_VERIFICATEUR_RECOURS)."""
    return config.modele_agent("verificateur", "gpt-6-luna"), config.modele_agent("verificateur_recours", "gpt-6-sol")


def titres(
    demonstrations: list[Demonstration], noeuds: dict[str, LigneNoeud], reperes: dict[str, str]
) -> dict[str, str]:
    """Nom de chaque démonstration dans l'agent graph : « Lemme 7 · récurrence » (repère de l'écran), sinon le nom
    du nœud. Clé : `cle_demonstration`."""
    def noeud(i: str) -> str:
        return reperes.get(i) or (noeuds[i].nom if i in noeuds else i)

    return {cle_demonstration(d): f"{noeud(d.noeud_id)} · {d.nom_demonstration}" for d in demonstrations}


def cle_demonstration(d: Demonstration) -> str:
    return f"{d.noeud_id}/{d.nom_demonstration}"


Raconter = Callable[[dict[str, Any]], Awaitable[None]]


async def _reperes(projet_id: str) -> dict[str, str]:
    """Repères de l'écran (« Lemme 7 ») ; vides si la vue ne se lit pas : ce n'est qu'un affichage."""
    try:
        return navigation.reperer(await asyncio.to_thread(lecture.charger_etat_vue, projet_id)).noeuds
    except Exception:
        return {}


async def verifier(projet_id: str, noeud_ids: list[str], raconter: Raconter | None = None) -> list[dict[str, Any]]:
    """Juge en parallèle les démonstrations « à vérifier » du graphe du projet et écrit chaque verdict. Renvoie un
    résultat par démonstration (ou son erreur, sans interrompre les autres). `raconter` reçoit l'avancement (début,
    chaque juge, chaque verdict, fin : voir `SuiviAgents.verification`) pour l'agent graph."""
    demonstrations = a_verifier(await asyncio.to_thread(lecture.lister_demonstrations, projet_id), noeud_ids)
    if not demonstrations:
        return []
    noeuds = {n.id: n for n in await asyncio.to_thread(lecture.lister_noeuds, projet_id)}
    juge, juge_recours = modeles_juges()
    economique = (juge, config.effort_agent("verificateur", "high"))
    recours = (juge_recours, config.effort_agent("verificateur_recours", "high"))
    limite = asyncio.Semaphore(config.MAX_VERIFICATIONS)
    noms = titres(demonstrations, noeuds, await _reperes(projet_id) if raconter else {})
    lean_actif = lean.disponible()

    async def dire(evenement: dict[str, Any]) -> None:
        if raconter is not None:
            try:
                await raconter(evenement)
            except Exception:
                pass  # l'agent graph manquera une étape, le verdict est quand même écrit

    await dire({"type": "debut", "total": len(demonstrations)})

    async with AsyncCodex(config=agent.config_codex()) as codex:
        await agent._connecter(codex)

        async def formaliser(
            d: Demonstration, verdict: Verdict, thread: AsyncThread, modele: str, effort: str
        ) -> Verdict:
            """Compile la preuve Lean du juge ; s'il y en a une et que Lean la refuse, le juge la corrige."""
            essai = 1
            while verdict.lean and lean_actif:
                resultat = await lean.compiler(verdict.lean)
                await dire({"type": "lean", "cle": cle_demonstration(d), "ok": resultat.ok, "essai": essai})
                if resultat.ok or essai >= config.ESSAIS_LEAN:
                    return apres_lean(verdict, resultat)
                essai += 1
                verdict = await tour(thread, demande_correction(resultat, essai - 1), modele, effort)
            return verdict

        async def jugement(d: Demonstration, texte: str, etape: str, modele: str, effort: str) -> Verdict:
            base = {"cle": cle_demonstration(d), "etape": etape, "modele": modele}
            await dire({"type": "juge", "titre": noms[base["cle"]], **base})
            verdict, thread = await juger(codex, texte, modele, effort)
            verdict = await formaliser(d, verdict, thread, modele, effort)
            final = etape == "recours" or not a_rejuger(verdict, config.SEUIL_CONFIANCE)
            await dire({"type": "verdict", **base, **asdict(verdict), "final": final})
            return verdict

        async def une(d: Demonstration) -> dict[str, Any]:
            cle = {"noeud_id": d.noeud_id, "nom_demonstration": d.nom_demonstration}
            async with limite:
                try:
                    texte = demande(d, noeuds)
                    verdict = await jugement(d, texte, "juge", *economique)
                    if a_rejuger(verdict, config.SEUIL_CONFIANCE):
                        verdict = await jugement(d, texte, "recours", *recours)
                    await asyncio.to_thread(
                        ecriture.noter_demonstration,
                        projet_id=projet_id,
                        **cle,
                        validite=verdict.validite,
                        confiance=verdict.confiance,
                        justification=verdict.justification,
                        auteur=AUTEUR,
                        lean=verdict.lean if verdict.lean_verifie else None,
                    )
                except Exception as erreur:
                    await dire({"type": "erreur", "cle": cle_demonstration(d), "message": str(erreur)})
                    return {**cle, "erreur": str(erreur)}
            return {**cle, **asdict(verdict)}

        try:
            return list(await asyncio.gather(*(une(d) for d in demonstrations)))
        finally:
            await dire({"type": "fin"})
