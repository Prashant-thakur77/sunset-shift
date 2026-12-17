package com.example.xml;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class CharsTest {
  @Test
  void readsTheBackingArray() throws Exception {
    assertEquals(5, Chars.backingLength("hello"));
  }
}
