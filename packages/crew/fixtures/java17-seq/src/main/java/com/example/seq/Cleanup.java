package com.example.seq;

/** Runtime.runFinalization() still works on JDK 21 and is deprecated for removal: a warning. */
public final class Cleanup {
  private Cleanup() {}

  @SuppressWarnings("deprecation")
  public static void runPendingFinalizers() {
    System.gc();
    Runtime.getRuntime().runFinalization();
  }
}
