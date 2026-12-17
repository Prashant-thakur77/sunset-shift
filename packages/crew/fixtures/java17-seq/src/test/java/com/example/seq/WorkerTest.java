package com.example.seq;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertFalse;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class WorkerTest {
  @Test
  void haltEndsALoopingThread() throws Exception {
    CountDownLatch started = new CountDownLatch(1);
    Thread thread =
        new Thread(
            () -> {
              started.countDown();
              while (!Thread.currentThread().isInterrupted()) {
                Thread.onSpinWait();
              }
            });
    thread.setDaemon(true);
    thread.start();
    started.await(5, TimeUnit.SECONDS);
    Worker.halt(thread);
    thread.join(5_000);
    assertFalse(thread.isAlive());
  }

  @Test
  void finalizersRun() {
    assertDoesNotThrow(Cleanup::runPendingFinalizers);
  }
}
