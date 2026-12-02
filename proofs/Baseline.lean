import Lean.Data.Json

structure Observations where
  allowance : Nat
  untouched : Nat
  touched : Nat
  canRatchet : Bool
  deriving Lean.FromJson

structure Verdict where
  retained : Nat
  touchedReported : Nat
  untouchedReported : Nat
  deriving Lean.ToJson

def retainedAllowance (allowance untouched : Nat) (canRatchet : Bool) : Nat :=
  if canRatchet then min allowance untouched else allowance

theorem allowance_never_grows (allowance untouched : Nat) (canRatchet : Bool) :
    retainedAllowance allowance untouched canRatchet ≤ allowance := by
  cases canRatchet <;> simp [retainedAllowance, Nat.min_le_left]

theorem replay_preserves_allowance (allowance untouched : Nat) (canRatchet : Bool) :
    retainedAllowance (retainedAllowance allowance untouched canRatchet) untouched canRatchet =
      retainedAllowance allowance untouched canRatchet := by
  cases canRatchet <;> simp [retainedAllowance, Nat.min_assoc]

def verdict (c : Observations) : Verdict :=
  { retained := retainedAllowance c.allowance c.untouched c.canRatchet
    touchedReported := c.touched
    untouchedReported := if c.allowance < c.untouched then c.untouched else 0 }

def main : IO Unit := do
  let stdin ← IO.getStdin
  let stdout ← IO.getStdout
  repeat
    let line ← stdin.getLine
    if line.isEmpty then break
    match Lean.Json.parse line >>= Lean.fromJson? (α := Observations) with
    | .ok input => stdout.putStrLn (Lean.toJson (verdict input)).compress
    | .error error => throw (IO.userError error)
