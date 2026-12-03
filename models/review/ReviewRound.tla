---- MODULE ReviewRound ----
EXTENDS FiniteSets, Naturals

Writers == {"first", "retry", "different"}
Entry(w) == IF w = "different" THEN "changed" ELSE "original"
Empty == "empty"
Terminal == {"accepted", "duplicate", "conflict"}

VARIABLES slot, phase, crashed
vars == <<slot, phase, crashed>>

Init == /\ slot = Empty
        /\ phase = [w \in Writers |-> "prepared"]
        /\ crashed = {}

Link(w) == /\ phase[w] = "prepared"
           /\ slot = Empty
           /\ slot' = Entry(w)
           /\ phase' = [phase EXCEPT ![w] = "linked"]
           /\ UNCHANGED crashed

Exists(w) == /\ phase[w] = "prepared"
             /\ slot # Empty
             /\ phase' = [phase EXCEPT ![w] = "reading"]
             /\ UNCHANGED <<slot, crashed>>

Compare(w) == /\ phase[w] = "reading"
              /\ phase' = [phase EXCEPT ![w] =
                     IF slot = Entry(w) THEN "duplicate" ELSE "conflict"]
              /\ UNCHANGED <<slot, crashed>>

Return(w) == /\ phase[w] = "linked"
             /\ phase' = [phase EXCEPT ![w] = "accepted"]
             /\ UNCHANGED <<slot, crashed>>

RetryAfterCrash(w) == /\ phase[w] = "linked"
                      /\ w \notin crashed
                      /\ phase' = [phase EXCEPT ![w] = "prepared"]
                      /\ crashed' = crashed \cup {w}
                      /\ UNCHANGED slot

Done == \A w \in Writers : phase[w] \in Terminal
Next == (\E w \in Writers : Link(w) \/ Exists(w) \/ Compare(w)
                               \/ Return(w) \/ RetryAfterCrash(w))
        \/ (Done /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

RepliesMatchRecord ==
    \A w \in Writers :
        /\ (phase[w] \in {"accepted", "duplicate"} => slot = Entry(w))
        /\ (phase[w] = "conflict" => slot # Empty /\ slot # Entry(w))

AtMostOnePublisher == Cardinality({w \in Writers : phase[w] = "accepted"}) <= 1
ImmutableRecord == [][slot # Empty => slot' = slot]_vars
EventuallyResolved == <>Done
====
