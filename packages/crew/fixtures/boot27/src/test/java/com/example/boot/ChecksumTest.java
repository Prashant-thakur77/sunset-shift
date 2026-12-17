package com.example.boot;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class ChecksumTest {
  @Test
  void hmacIsHexOfThirtyTwoBytes() throws Exception {
    assertEquals(64, Checksum.hmac("key", "text").length());
  }
}
