package com.example.seq;

import java.util.ArrayList;
import java.util.Optional;

/** A list with its own getFirst(): on JDK 21 it clashes with SequencedCollection.getFirst(). */
public class Ring<E> extends ArrayList<E> {
  private static final long serialVersionUID = 1L;

  public Optional<E> getFirst() {
    return isEmpty() ? Optional.empty() : Optional.of(iterator().next());
  }

  public E head() {
    return getFirst().orElseThrow();
  }
}
