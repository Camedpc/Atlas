-- Preuves Lean 4 et suppression de nœuds.
--
-- `lean` : le code Lean 4 (avec Mathlib) qui a compilé sans `sorry` pour cette démonstration ; vide tant qu'elle
-- n'a pas été vérifiée par Lean. Une démonstration valide dont la preuve Lean compile est dessinée en vert.
alter table public.demonstrations add column lean text;

-- Les agents peuvent supprimer des nœuds (en cascade : leurs démonstrations, et celles qui les citent) et des
-- démonstrations ; le journal garde l'état d'avant.
alter table public.journal drop constraint journal_action_check;
alter table public.journal add constraint journal_action_check check (action in (
  'creation_noeud', 'modification_noeud', 'ajout_demonstration', 'modification_demonstration', 'verdict',
  'import', 'vue', 'figure', 'document', 'suppression_noeud', 'suppression_demonstration'
));
