package com.example.archive;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class PackerTest {
  @Test
  void writesThePack200Magic() throws Exception {
    byte[] packed = Packer.packOneEntry("a.txt", "hello".getBytes(StandardCharsets.UTF_8));
    assertEquals(0xCAFED00D, ((packed[0] & 0xff) << 24) | ((packed[1] & 0xff) << 16)
        | ((packed[2] & 0xff) << 8) | (packed[3] & 0xff));
  }
}
