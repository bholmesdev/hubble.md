---- MODULE AssetCleanup ----

VARIABLES references, blobAvailable, orphan
vars == <<references, blobAvailable, orphan>>

Notes == {"A", "B"}

Init ==
    /\ references = Notes
    /\ blobAvailable = TRUE
    /\ orphan = "unmarked"

AddReference(note) ==
    /\ note \notin references
    /\ references' = references \cup {note}
    /\ UNCHANGED <<blobAvailable, orphan>>

RemoveReference(note) ==
    /\ note \in references
    /\ references' = references \ {note}
    /\ UNCHANGED <<blobAvailable, orphan>>

MarkOrphan ==
    /\ blobAvailable
    /\ references = {}
    /\ orphan = "unmarked"
    /\ orphan' = "waiting"
    /\ UNCHANGED <<references, blobAvailable>>

GracePeriodPasses ==
    /\ orphan = "waiting"
    /\ orphan' = "expired"
    /\ UNCHANGED <<references, blobAvailable>>

ClearMark ==
    /\ references # {}
    /\ orphan # "unmarked"
    /\ orphan' = "unmarked"
    /\ UNCHANGED <<references, blobAvailable>>

\* The cleanup mutation checks current note references in the same transaction as deletion.
Sweep ==
    /\ blobAvailable
    /\ references = {}
    /\ orphan = "expired"
    /\ blobAvailable' = FALSE
    /\ UNCHANGED <<references, orphan>>

Upload ==
    /\ ~blobAvailable
    /\ blobAvailable' = TRUE
    /\ orphan' = "unmarked"
    /\ UNCHANGED references

Next ==
    \/ \E note \in Notes: AddReference(note) \/ RemoveReference(note)
    \/ MarkOrphan \/ GracePeriodPasses \/ ClearMark \/ Sweep \/ Upload

Spec == Init /\ [][Next]_vars

SweepKeepsReferencedAsset ==
    [][(blobAvailable /\ ~blobAvailable') => references = {}]_vars

ReferencedAssetIsAvailable ==
    references # {} => blobAvailable

====
