---- MODULE CloudSyncDelete ----

CONSTANT RequireMatchingRevision
VARIABLES serverRevision, deleteStatus

\* B makes one delete attempt based on the revision it last synced.
BLastSyncedRevision == 1

Init ==
    /\ serverRevision = BLastSyncedRevision
    /\ deleteStatus = "not sent"

BQueuesDelete ==
    /\ deleteStatus = "not sent"
    /\ serverRevision = BLastSyncedRevision
    /\ deleteStatus' = "pending"
    /\ UNCHANGED serverRevision

APushesEdit ==
    /\ serverRevision = 1
    /\ deleteStatus # "applied"
    /\ serverRevision' = 2
    /\ UNCHANGED deleteStatus

ServerHandlesDelete ==
    /\ deleteStatus = "pending"
    /\ deleteStatus' =
        IF RequireMatchingRevision /\ serverRevision # BLastSyncedRevision
        THEN "rejected"
        ELSE "applied"
    /\ UNCHANGED serverRevision

Next == BQueuesDelete \/ APushesEdit \/ ServerHandlesDelete

Spec == Init /\ [][Next]_<<serverRevision, deleteStatus>>

DeleteOnlyItsExpectedRevision ==
    deleteStatus = "applied" => serverRevision = BLastSyncedRevision

====
