package com.acme.core;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class CoreTest {
  @Test
  void one() {
    assertEquals(1, new Core().one());
  }

  @Test
  void oneAgain() {
    assertEquals(1, new Core().one());
  }
}
