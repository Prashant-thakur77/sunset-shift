package com.example.calc;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/** Small arithmetic and file helpers with something for each kind of test to check. */
public final class Calc {
  private Calc() {}

  public static int add(int a, int b) {
    return a + b;
  }

  public static int divide(int a, int b) {
    if (b == 0) throw new IllegalArgumentException("division by zero");
    return a / b;
  }

  public static long fib(int n) {
    long a = 0;
    long b = 1;
    for (int i = 0; i < n; i++) {
      long next = a + b;
      a = b;
      b = next;
    }
    return a;
  }

  public static Path save(Path dir, String name, int value) throws IOException {
    return Files.writeString(dir.resolve(name), Integer.toString(value));
  }
}
