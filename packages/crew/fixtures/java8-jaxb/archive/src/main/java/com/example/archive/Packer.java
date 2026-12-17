package com.example.archive;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.jar.JarEntry;
import java.util.jar.JarInputStream;
import java.util.jar.JarOutputStream;
import java.util.jar.Pack200;

/** Packs a jar with Pack200, which JDK 14 removed. */
public final class Packer {
  private Packer() {}

  public static byte[] packOneEntry(String name, byte[] content) throws IOException {
    ByteArrayOutputStream jar = new ByteArrayOutputStream();
    try (JarOutputStream out = new JarOutputStream(jar)) {
      out.putNextEntry(new JarEntry(name));
      out.write(content);
      out.closeEntry();
    }
    ByteArrayOutputStream packed = new ByteArrayOutputStream();
    try (JarInputStream in = new JarInputStream(new ByteArrayInputStream(jar.toByteArray()))) {
      Pack200.newPacker().pack(in, packed);
    }
    return packed.toByteArray();
  }
}
