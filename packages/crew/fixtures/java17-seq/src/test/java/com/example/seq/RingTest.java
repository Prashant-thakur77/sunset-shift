package com.example.seq;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.NoSuchElementException;
import org.junit.jupiter.api.Test;

class RingTest {
  @Test
  void headIsTheFirstElement() {
    Ring<String> ring = new Ring<>();
    ring.add("a");
    ring.add("b");
    assertEquals("a", ring.head());
  }

  @Test
  void emptyRingHasNoHead() {
    assertThrows(NoSuchElementException.class, () -> new Ring<String>().head());
  }
}
