package com.example.seq;

/** Stops threads. Thread.stop() throws UnsupportedOperationException on JDK 21. */
public final class Worker {
  private Worker() {}

  @SuppressWarnings("removal")
  public static void halt(Thread thread) {
    thread.stop();
  }
}
