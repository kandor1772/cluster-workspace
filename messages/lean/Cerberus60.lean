import Mathlib

/- The default Cerberus run has 60 states, moves 6 and 10, and goal 0.
   With step counts a and b the total displacement is 6a + 10b modulo 60.
   Conversely, any such counts can be realized by taking the sixes first. -/
namespace Cerberus60

def ReachesZero (x : Fin 60) : Prop :=
  ∃ a b : ℕ, (x.val + 6 * a + 10 * b) % 60 = 0

theorem unreachable_iff_odd (x : Fin 60) : ¬ ReachesZero x ↔ x.val % 2 = 1 := by
  constructor
  · intro unreachable
    by_contra h
    -- Three sixes and four tens add 58, moving back two states.
    exact unreachable ⟨3 * (x.val / 2), 4 * (x.val / 2), by omega⟩
  · rintro odd ⟨a, b, goal⟩
    omega

open scoped Classical in
theorem unreachable_count :
    (Finset.univ.filter (fun x : Fin 60 => ¬ ReachesZero x)).card = 30 := by
  have h : (Finset.univ.filter (fun x : Fin 60 => ¬ ReachesZero x)) =
      (Finset.univ.filter (fun x : Fin 60 => x.val % 2 = 1)) := by
    ext x
    simp [unreachable_iff_odd]
  rw [h]
  decide

#check unreachable_iff_odd
#check unreachable_count
#print axioms unreachable_iff_odd
#print axioms unreachable_count

end Cerberus60
