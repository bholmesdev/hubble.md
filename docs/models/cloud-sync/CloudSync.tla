---- MODULE CloudSync ----

CONSTANT FileKind

VARIABLES remote, devices, passes

Clients == {"A", "B"}
Missing == "missing"
Original == "original"
Hashes == {Missing, Original} \cup Clients
Row(hash, deleted) == [hash |-> hash, deleted |-> deleted]
EmptyRow == Row(Missing, FALSE)
Idle == [phase |-> "idle", disk |-> Missing, remote |-> EmptyRow]
Local(hash) == [disk |-> hash, baseline |-> hash, copies |-> {}, edited |-> FALSE]
vars == <<remote, devices, passes>>

Init ==
    \E hash \in {Missing, Original}:
        /\ remote = Row(hash, FALSE)
        /\ devices = [c \in Clients |-> Local(hash)]
        /\ passes = [c \in Clients |-> Idle]

\* Each device can save one distinct version, including before its next sync.
Edit(c) ==
    /\ ~devices[c].edited
    /\ devices' = [devices EXCEPT ![c].disk = c, ![c].edited = TRUE]
    /\ UNCHANGED <<remote, passes>>

DeleteOnDisk(c) ==
    /\ devices[c].disk # Missing
    /\ devices' = [devices EXCEPT ![c].disk = Missing]
    /\ UNCHANGED <<remote, passes>>

ScanDisk(c) ==
    /\ passes[c].phase = "idle"
    /\ passes' = [passes EXCEPT ![c] =
        [Idle EXCEPT !.phase = "scanned", !.disk = devices[c].disk]]
    /\ UNCHANGED <<remote, devices>>

ReadServer(c) ==
    /\ passes[c].phase = "scanned"
    /\ passes' = [passes EXCEPT ![c].phase = "read", ![c].remote = remote]
    /\ UNCHANGED <<remote, devices>>

Live(row) == row.hash # Missing /\ ~row.deleted
TrackedEdit(disk, baseline) == baseline # Missing /\ disk # Missing /\ disk # baseline

\* The plan uses captured file hashes. Each client's baseline stays fixed until its checkpoint.
Plan(c) ==
    LET disk == passes[c].disk
        baseline == devices[c].baseline
        seen == passes[c].remote
        localChanged == disk # baseline
        diverged == seen.hash # baseline /\ seen.hash # disk
    IN IF disk = Missing THEN
           IF Live(seen) THEN
               IF baseline = Missing \/ (FileKind = "markdown" /\ seen.hash # baseline)
               THEN "pull"
               ELSE "deleteRemote"
           ELSE "forget"
       ELSE IF seen.deleted THEN
           IF TrackedEdit(disk, baseline) THEN "push" ELSE "deleteLocal"
       ELSE IF seen.hash = Missing THEN "push"
       ELSE IF diverged THEN
           IF FileKind = "markdown" /\ localChanged THEN "conflict" ELSE "pull"
       ELSE IF localChanged THEN "push"
       ELSE "keep"

Apply(c) ==
    /\ passes[c].phase = "read"
    /\ LET plan == Plan(c)
           seen == passes[c].remote
           disk == passes[c].disk
           current == devices[c]
           failed == (plan = "deleteLocal" /\ current.disk = Missing)
                     \/ (FileKind = "asset" /\ plan = "pull" /\ remote # seen)
       IN /\ remote' = CASE plan = "push" -> Row(disk, FALSE)
                            [] plan = "deleteRemote" -> Row(remote.hash, TRUE)
                            [] OTHER -> remote
          /\ devices' = [devices EXCEPT ![c] =
                 IF failed THEN current
                 ELSE CASE plan = "pull" -> [current EXCEPT !.disk = seen.hash]
                        [] plan = "conflict" -> [current EXCEPT
                               !.disk = seen.hash, !.copies = @ \cup {disk}]
                        [] plan = "deleteLocal" -> [current EXCEPT !.disk = Missing]
                        [] OTHER -> current]
          /\ passes' = [passes EXCEPT ![c] =
                 IF failed THEN Idle ELSE [@ EXCEPT !.phase = "applied"]]

Checkpoint(c) ==
    /\ passes[c].phase = "applied"
    /\ devices' = [devices EXCEPT ![c].baseline =
        CASE Plan(c) = "push" -> passes[c].disk
          [] Plan(c) \in {"pull", "conflict"} -> passes[c].remote.hash
          [] Plan(c) \in {"deleteLocal", "deleteRemote", "forget"} -> Missing
          [] OTHER -> @]
    /\ passes' = [passes EXCEPT ![c] = Idle]
    /\ UNCHANGED remote

\* A disk or server write can finish before .hubble/state.json is saved.
LoseCheckpoint(c) ==
    /\ passes[c].phase = "applied"
    /\ passes' = [passes EXCEPT ![c] = Idle]
    /\ UNCHANGED <<remote, devices>>

Next ==
    \E c \in Clients:
        Edit(c) \/ DeleteOnDisk(c) \/ ScanDisk(c) \/ ReadServer(c)
        \/ Apply(c) \/ Checkpoint(c) \/ LoseCheckpoint(c)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ remote \in [hash : Hashes, deleted : BOOLEAN]
    /\ remote.deleted => remote.hash # Missing
    /\ devices \in [Clients ->
           [disk : Hashes, baseline : Hashes, copies : SUBSET (Hashes \ {Missing}), edited : BOOLEAN]]
    /\ passes \in [Clients ->
           [phase : {"idle", "scanned", "read", "applied"}, disk : Hashes,
            remote : [hash : Hashes, deleted : BOOLEAN]]]

\* Check what happens when a new remote edit or a tombstone is already visible in the snapshot.
ObservedDivergenceKeepsBoth ==
    [][\A c \in Clients:
        LET seen == passes[c].remote
            disk == passes[c].disk
            baseline == devices[c].baseline
        IN (Apply(c) /\ Live(seen)
            /\ disk # Missing /\ disk # baseline
            /\ seen.hash # baseline /\ seen.hash # disk)
           => (devices'[c].disk = seen.hash /\ disk \in devices'[c].copies)]_vars

ObservedDeleteKeepsTrackedEdit ==
    [][\A c \in Clients:
        (Apply(c) /\ passes[c].remote.deleted
         /\ TrackedEdit(passes[c].disk, devices[c].baseline))
        => remote' = Row(passes[c].disk, FALSE)]_vars

\* Candidate safety rules. Each can be checked independently to get its own trace.
PushDoesNotOverwriteUnseenEdit ==
    [][\A c \in Clients:
        (Apply(c) /\ Plan(c) = "push" /\ Live(remote)
         /\ remote # passes[c].remote)
        => remote'.hash = remote.hash]_vars

DeleteDoesNotHideUnseenEdit ==
    [][\A c \in Clients:
        (Apply(c) /\ Plan(c) = "deleteRemote" /\ Live(remote)
         /\ remote.hash # passes[c].remote.hash)
        => Live(remote')]_vars

SyncDoesNotDiscardEditAfterScan ==
    [][\A c \in Clients:
        (Apply(c) /\ devices[c].disk = c /\ passes[c].disk # c)
        => devices'[c].disk = c \/ c \in devices'[c].copies]_vars

PulledEditDoesNotReviveDeletedFile ==
    [][\A c \in Clients:
        (Apply(c) /\ remote.deleted /\ passes[c].remote.deleted
         /\ passes[c].disk \in (Clients \ {c}))
        => remote'.deleted]_vars

UntrackedFileSurvivesTombstone ==
    [][\A c \in Clients:
        (Apply(c) /\ passes[c].remote.deleted /\ devices[c].baseline = Missing
         /\ passes[c].disk = c /\ devices[c].disk = c)
        => devices'[c].disk = c]_vars

====
