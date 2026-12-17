package com.example.calc;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeTrue;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.After;
import org.junit.Before;
import org.junit.Ignore;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class CalcTest {
  @Rule public TemporaryFolder folder = new TemporaryFolder();

  private int base;

  @Before
  public void setUp() {
    base = 40;
  }

  @After
  public void tearDown() {
    base = 0;
  }

  @Test
  public void addsWithMessage() {
    assertEquals("forty plus two", 42, Calc.add(base, 2));
  }

  @Test(expected = IllegalArgumentException.class)
  public void refusesDivisionByZero() {
    Calc.divide(base, 0);
  }

  @Test(timeout = 2000)
  public void fibIsQuick() {
    assertEquals(832040L, Calc.fib(30));
  }

  @Ignore("kept to check that @Ignore becomes @Disabled")
  @Test
  public void ignored() {
    assertEquals(1, Calc.add(1, 1));
  }

  @Test
  public void onlyOnUnixLikePaths() {
    assumeTrue(File.separatorChar == '/');
    assertEquals(3, Calc.divide(base - 31, 3));
  }

  @Test
  public void savesIntoTemporaryFolder() throws Exception {
    File dir = folder.newFolder("out");
    Path saved = Calc.save(dir.toPath(), "v.txt", 7);
    assertTrue(Files.exists(saved));
    assertEquals("7", Files.readString(saved));
  }
}
