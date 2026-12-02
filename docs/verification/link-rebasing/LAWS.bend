import Base
import ./paths.bend as Paths

# Hubble removes a shared prefix and emits one '..' per remaining source
# segment, followed by the remaining target segments. The shared ancestor
# need not be the deepest one for destination preservation to hold.
law common_ancestor:
  for +common: Paths.Path
  for +sourceTail: Paths.Path
  for +targetTail: Paths.Path
  {Paths.resolve(Paths.attach(sourceTail, common), Paths.rebase(sourceTail, targetTail)) == Paths.attach(targetTail, common) : Paths.Path}

law source_move:
  for +oldSource: Paths.Path
  for +oldLink: Paths.Link
  for +newSource: Paths.Path
  {Paths.resolve(newSource, Paths.rebase(newSource, Paths.resolve(oldSource, oldLink))) == Paths.resolve(oldSource, oldLink) : Paths.Path}

law target_move:
  for +oldSource: Paths.Path
  for +oldLink: Paths.Link
  for move: Paths.Path -> Paths.Path
  {Paths.resolve(oldSource, Paths.rebase(oldSource, move(Paths.resolve(oldSource, oldLink)))) == move(Paths.resolve(oldSource, oldLink)) : Paths.Path}

law both_move:
  for +oldSource: Paths.Path
  for +oldLink: Paths.Link
  for +newSource: Paths.Path
  for move: Paths.Path -> Paths.Path
  {Paths.resolve(newSource, Paths.rebase(newSource, move(Paths.resolve(oldSource, oldLink)))) == move(Paths.resolve(oldSource, oldLink)) : Paths.Path}
