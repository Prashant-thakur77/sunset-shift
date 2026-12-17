package com.example.calc;

import static org.junit.Assert.assertEquals;

import java.util.Arrays;
import java.util.Collection;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.junit.runners.Parameterized;
import org.junit.runners.Parameterized.Parameters;

@RunWith(Parameterized.class)
public class AddParameterizedTest {
  @Parameters
  public static Collection<Object[]> data() {
    return Arrays.asList(new Object[][] {{1, 2, 3}, {2, 3, 5}, {-1, 1, 0}});
  }

  private final int a;
  private final int b;
  private final int sum;

  public AddParameterizedTest(int a, int b, int sum) {
    this.a = a;
    this.b = b;
    this.sum = sum;
  }

  @Test
  public void adds() {
    assertEquals(sum, Calc.add(a, b));
  }
}
